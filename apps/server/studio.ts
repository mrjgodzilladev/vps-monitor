import type { FastifyInstance } from 'fastify'
import type { Config } from './config.ts'
import { day, minute, type Store } from './store.ts'
import { percent, type Plan, type Sample } from '../../packages/shared/model.ts'

const closed = { type: 'object', additionalProperties: false }
const name = { type: 'string', pattern: '^[a-zA-Z0-9][a-zA-Z0-9 _.-]{0,47}$' }
const bounded = (maximum: number) => ({ type: 'number', minimum: 0, maximum })
const incidentParams = { ...closed, properties: { id: { type: 'string', pattern: '^[1-9][0-9]{0,14}$' } }, required: ['id'] }

export function project(sample: Sample | null, plan: Plan, primaryMount: string | undefined) {
  const disk = sample?.disks.find(item => item.mount === primaryMount)
  function budget(total: number | undefined, available: number | undefined, extra: number, unit: number) {
    return total === undefined || available === undefined ? null : (available - total * plan.reserve / 100) / unit - extra
  }
  const ramRemainingMiB = budget(sample?.memory?.total, sample?.memory?.available, plan.ramMiB, 2 ** 20)
  const diskRemainingGiB = budget(disk?.total, disk?.available, plan.diskGiB, 2 ** 30)
  const cpuRemainingPoints = sample?.cpu == null ? null : 100 - sample.cpu - plan.reserve - plan.cpu
  return { plan, sampledAt: sample?.at ?? null, mount: disk?.mount ?? null,
    observed: { memoryTotal: sample?.memory?.total ?? null, diskTotal: disk?.total ?? null, cpuPercent: sample?.cpu ?? null, memoryPercent: percent(sample?.memory ?? null), diskPercent: percent(disk ?? null) },
    remaining: { ramRemainingMiB, diskRemainingGiB, cpuRemainingPoints },
    limiters: [['RAM', ramRemainingMiB], ['Disco', diskRemainingGiB], ['CPU', cpuRemainingPoints]]
      .filter(([, value]) => typeof value === 'number' && value < 0).map(([label]) => label) }
}

export function csvCell(value: string | number | null) {
  const raw = value === null ? '' : String(value)
  const safe = typeof value === 'string' && /^(?:[\t\r\n]|\s*[=+@-])/u.test(raw) ? "'" + raw : raw
  return '"' + safe.replaceAll('"', '""') + '"'
}

export function studio(app: FastifyInstance, store: Store, config: Config, clock: () => number,
    getSample: () => Sample | null, serviceIds: string[]) {
  const plans = store.db.prepare('SELECT * FROM plans ORDER BY name LIMIT 24')
  const planCount = store.db.prepare('SELECT count(*) AS total FROM plans')
  const hasPlan = store.db.prepare('SELECT 1 FROM plans WHERE name=?')
  const save = store.db.prepare('INSERT INTO plans VALUES (?, ?, ?, ?, ?) ON CONFLICT(name) DO UPDATE SET reserve=excluded.reserve,cpu=excluded.cpu,ramMiB=excluded.ramMiB,diskGiB=excluded.diskGiB')
  const findIncident = store.db.prepare('SELECT id FROM incidents WHERE id=?')
  const acknowledge = store.db.prepare('UPDATE incidents SET acknowledged=coalesce(acknowledged, ?) WHERE id=? AND resolved IS NULL')
  const silence = store.db.prepare('UPDATE incidents SET silencedUntil=? WHERE id=? AND resolved IS NULL')
  const notes = store.db.prepare('SELECT id,at,text FROM incident_notes WHERE incident=? ORDER BY id DESC LIMIT 40')
  const insertNote = store.db.prepare('INSERT INTO incident_notes(incident,at,text) SELECT ?,?,? WHERE (SELECT count(*) FROM incident_notes WHERE incident=?) < 40')
  const primaryMount = config.demo ? '/' : config.mounts[0]
  const currentSample = () => {
    const sample = getSample()
    return sample && clock() - sample.at <= 15_000 ? sample : null
  }

  app.get('/api/plans', async () => (plans.all() as unknown as Plan[]).map(plan => project(currentSample(), plan, primaryMount)))
  app.post<{ Body: Plan }>('/api/plans', { schema: { body: { ...closed, required: ['name', 'reserve', 'cpu', 'ramMiB', 'diskGiB'],
    properties: { name, reserve: bounded(90), cpu: bounded(100), ramMiB: bounded(1_048_576), diskGiB: bounded(1_048_576) } } } },
  async (request, reply) => {
    const plan = request.body
    if (!hasPlan.get(plan.name) && Number(planCount.get()?.total) >= 24) return reply.code(409).send({ error: 'Limite de 24 cenários.' })
    save.run(plan.name, plan.reserve, plan.cpu, plan.ramMiB, plan.diskGiB)
    return project(currentSample(), plan, primaryMount)
  })

  app.get<{ Params: { id: string } }>('/api/incidents/:id', { schema: { params: incidentParams } }, async (request, reply) => {
    if (!findIncident.get(Number(request.params.id))) return reply.code(404).send()
    return { notes: notes.all(Number(request.params.id)) }
  })
  type IncidentAction = { action: 'ack' | 'silence' | 'note'; minutes?: number; text?: string }
  app.post<{ Params: { id: string }; Body: IncidentAction }>('/api/incidents/:id', {
    schema: { params: incidentParams, body: { ...closed, required: ['action'], properties: {
      action: { enum: ['ack', 'silence', 'note'] }, minutes: { type: 'integer', minimum: 0, maximum: 1440 },
      text: { type: 'string', minLength: 1, maxLength: 400 },
    } } },
  }, async (request, reply) => {
    const id = Number(request.params.id)
    const now = clock()
    const { action, minutes, text } = request.body
    if (!findIncident.get(id)) return reply.code(404).send()
    const result = action === 'ack' ? acknowledge.run(now, id)
      : action === 'silence' && minutes !== undefined ? silence.run(minutes ? now + minutes * minute : null, id)
      : action === 'note' && text?.trim() ? insertNote.run(id, now, text.trim(), id) : null
    if (!result) return reply.code(400).send({ error: 'Informe a duração ou uma anotação válida.' })
    if (!result.changes) return reply.code(409).send({ error: 'Incidente resolvido ou limite de anotações atingido.' })
    return reply.code(204).send()
  })

  app.get<{ Querystring: { format?: 'json' | 'csv' | 'md' } }>('/api/report', { schema: { querystring: {
    ...closed, properties: { format: { enum: ['json', 'csv', 'md'] } },
  } } }, async (request, reply) => {
    const to = clock()
    const from = to - day
    const step = 15 * minute
    const metricKeys = ['cpu', 'memory']
    const firstBucket = Math.ceil(from / step) * step
    const expectedBuckets = Math.floor((to - firstBucket) / step) + 1
    const points = store.history(minute, step, firstBucket, to, metricKeys)
    const metricsCoverage = metricKeys.map(key => ({
      key, expectedBuckets, missingBuckets: expectedBuckets - points.filter(point => point.key === key).length,
    }))
    const services = serviceIds.map(id => {
      const { summary } = store.checkHistory(id, to)
      return { id, ...summary }
    })
    const incidents = store.incidents(to).filter(item => item.started <= to && (item.resolved === null || item.resolved > from))
    const methodology = 'Últimas 24 h. CPU/RAM em médias ponderadas de 15 min, com apenas baldes iniciados no recorte. Disponibilidade HTTP por verificações realizadas. Cobertura HTTP por intervalos de 30 s. Lacunas não provam falha ou sucesso. Incidentes limitados a 200 registros.'
    const format = request.query.format ?? 'json'
    reply.header('Content-Disposition', `attachment; filename="vps-monitor-24h.${format}"`)
    if (format === 'json') return { from, to, methodology, metricsCoverage, points, services, incidents }
    const rows: (string | number | null)[][] = [
      ['categoria', 'origem', 'inicio_ms', 'fim_ms', 'valor', 'unidade', 'amostras', 'min', 'max', 'intervalos_sem_amostra'],
      ['metodologia', methodology, from, to],
      ...metricsCoverage.map(row => ['cobertura', row.key, firstBucket, to, row.expectedBuckets, 'intervalos', null, null, null, row.missingBuckets]),
      ...points.map(row => ['métrica', row.key, row.at, Math.min(row.at + step, to), row.avg, '%', row.count, row.min, row.max]),
      ...services.map(row => ['serviço', row.id, from, to, row.availability, 'fração', row.checks, null, null, row.missingSlots]),
      ...incidents.map(row => ['incidente', row.key, row.started, row.resolved, row.severity, null]),
    ]
    if (format === 'csv') return reply.type('text/csv; charset=utf-8').send(rows.map(row => row.map(csvCell).join(',')).join('\r\n'))
    const md = (value: unknown) => String(value ?? '—').replace(/[&<>|\\`]/g, char => '&#' + char.charCodeAt(0) + ';').replace(/[\r\n]/g, ' ')
    return reply.type('text/markdown; charset=utf-8').send([
      '# VPS Monitor — 24 h', '', `${new Date(from).toISOString()} — ${new Date(to).toISOString()}`, '', methodology, '',
      '| ' + rows[0].join(' | ') + ' |', '|' + ' --- |'.repeat(rows[0].length),
      ...rows.slice(2).map(row => '| ' + rows[0].map((_, index) => md(row[index])).join(' | ') + ' |'),
    ].join('\n'))
  })
}
