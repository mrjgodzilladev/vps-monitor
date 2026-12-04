import { studio } from './studio.ts'
import Fastify from 'fastify'
import { readFile } from 'node:fs/promises'
import { arch, availableParallelism, release } from 'node:os'
import { resolve } from 'node:path'
import { linuxCollector } from './collector.ts'
import { type Config } from './config.ts'
import { databaseBudgetMiB, day, minute, openStore } from './store.ts'
import { auth, rateLimiter } from './auth.ts'
import { alerts } from './alerts.ts'
import { fetchTarget, probe } from './probe.ts'
import { netdata } from './netdata.ts'
import { demoContainers, demoSample } from './demo.ts'
import { serviceInterval, limits, type Containers, type Sample, type Service } from '../../packages/shared/model.ts'

export function makeApp(config: Config, clock = Date.now, sources: {
  collect?: (signal: AbortSignal) => Promise<Sample>
  check?: typeof probe
  registerTick?: (interval: number, tick: () => Promise<void> | undefined) => void
} = {}) {
  const app = Fastify({ bodyLimit: 4096, trustProxy: false, logger: false, requestTimeout: 10_000,
    connectionTimeout: 15_000, ajv: { customOptions: { removeAdditional: false, coerceTypes: false } } })
  const store = openStore(config.db)
  const identity = auth(store, config.origin.startsWith('https:'))
  const alert = alerts(store, config.rules)
  const loginBudget = rateLimiter(8, minute)
  const apiBudget = rateLimiter(300, minute)
  const readLinux = sources.collect ?? linuxCollector(config.mounts, config.interfaces)
  const checkTarget = sources.check ?? probe
  const interval = 5000
  const shutdown = new AbortController()
  let sample: Sample | null = null
  let containers: Containers = { state: config.netdata ? 'unavailable' : 'disabled', at: null, rows: [] }
  const services = config.demo ? ['Gateway', 'API', 'Status'] : config.services.map(target => target.id)
  const serviceState = new Map<string, Service>()
  const jobs = new Set<Promise<void>>()
  const timers: NodeJS.Timeout[] = []
  const active = new Set<() => Promise<void>>()
  const warn = () => console.error('Falha em uma tarefa interna do VPS Monitor.')
  function schedule(task: () => Promise<void>, interval: number) {
    const run = () => {
      if (shutdown.signal.aborted || active.has(task)) return
      active.add(task)
      const job = Promise.resolve().then(task).catch(warn).finally(() => {
        active.delete(task)
        jobs.delete(job)
      })
      jobs.add(job)
      return job
    }
    run()
    if (sources.registerTick) sources.registerTick(interval, run)
    else timers.push(setInterval(run, interval))
  }

  function recordService(id: string, result: Awaited<ReturnType<typeof probe>>, at: number) {
    const last = serviceState.get(id)
    if (last && at <= last.at) return
    const failures = result.ok ? 0 : ((last && at - last.at <= 45_000 ? last.failures : 0) + 1)
    store.transaction(() => {
      store.addCheck({ ...result, id, failures, at, checks: 0, successes: 0 })
      const slow = result.ok && result.latency >= 1000
      const sustainedSlow = slow && last?.ok && last.latency >= 1000 && at - last.at <= 45_000
      const signal = result.ok ? (sustainedSlow ? 2 : slow && store.incident(`http:${id}`) ? 1 : 0) : failures
      alert.observe(`http:${id}`, signal, at, limits.http, true, result.ok && slow ? 'latency' : 'failures')
    })
    const latest = store.service(id, at)
    if (latest) serviceState.set(id, latest)
  }

  function fixtures(now: number) {
    for (let index = 1440; index >= 1; index--) {
      const at = now - index * minute
      if (index > 13 && index < 20) continue
      store.record(demoSample(at))
    }
    store.transaction(() => {
      for (let index = 2879; index > 5; index--) {
        if (index >= 481 && index <= 510) continue
        for (const [offset, id] of services.entries()) {
          store.addCheck({ id, at: now - index * serviceInterval, ok: true, status: 200,
            latency: 18 + offset * 31 + index % 7, failures: 0, checks: 0, successes: 0 })
        }
      }
    })
    for (let index = 5; index >= 0; index--) {
      for (const [offset, id] of services.entries()) {
        const down = id === 'Status' && index < 3
        recordService(id, { ok: !down, status: down ? 503 : 200, latency: 18 + offset * 31 + (index % 7) }, now - index * 30_000)
      }
    }
    for (const delta of [25_000, 20_000, 15_000, 10_000]) alert.observe('disk:/', 82, now - delta, limits.disk)
    for (const delta of [600_000, 595_000, 590_000, 585_000]) alert.observe('cpu', 92, now - delta, limits.cpu)
    for (const delta of [400_000, 395_000, 390_000, 385_000]) alert.observe('cpu', 40, now - delta, limits.cpu)
    containers = { ...demoContainers, at: now }
  }

  app.addHook('onReady', async () => {
    if (config.demo) fixtures(clock())
    else for (const id of services) {
      const previous = store.service(id, clock())
      if (previous) serviceState.set(id, previous)
    }
    schedule(async () => {
      sample = config.demo ? demoSample(clock()) : await readLinux(AbortSignal.timeout(4000))
      store.record(sample)
      alert.sample(sample, config.demo ? ['/'] : config.mounts)
    }, interval)
    if (!config.demo && config.services.length) schedule(async () => {
      for (let index = 0; !shutdown.signal.aborted && index < config.services.length; index += 4) {
        await Promise.all(config.services.slice(index, index + 4).map(async target => {
          const result = await checkTarget(target, shutdown.signal)
          if (!shutdown.signal.aborted) recordService(target.id, result, clock())
        }))
      }
    }, serviceInterval)
    if (!config.demo && config.netdata) schedule(async () => { containers = await netdata(config.netdata, (target, limit) => fetchTarget(target, limit, 4500, shutdown.signal)) }, 30_000)
    schedule(async () => {
      const now = clock()
      while (!shutdown.signal.aborted && store.pruneBatch(now, config.retentionDays ?? 30)) {
        await new Promise<void>(done => setImmediate(done))
      }
    }, day)
  })
  app.addHook('preClose', async () => {
    timers.forEach(clearInterval)
    shutdown.abort()
    await Promise.allSettled(jobs)
  })
  app.addHook('onClose', async () => store.db.close())
  app.setErrorHandler((error: { statusCode?: number }, _request, reply) => {
    const status = error.statusCode && error.statusCode >= 400 && error.statusCode < 500 ? error.statusCode : 500
    if (status === 500) warn()
    reply.code(status).send({ error: status === 500 ? 'Erro interno.' : 'Requisição inválida.' })
  })

  const sessions = new WeakMap<object, NonNullable<ReturnType<typeof identity.session>>>()
  app.addHook('onRequest', async (request, reply) => {
    reply.headers({
      'Content-Security-Policy': "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
      'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer',
      'Cache-Control': 'no-store',
    })
    if (config.origin.startsWith('https:')) reply.header('Strict-Transport-Security', 'max-age=31536000')
    const path = request.url.split('?')[0]
    if (!path.startsWith('/api/')) return
    const origin = request.headers.origin
    if ((origin && origin !== config.origin) || (request.method !== 'GET' && request.method !== 'HEAD' && origin !== config.origin)) {
      return reply.code(403).send({ error: 'Origem recusada.' })
    }
    const now = clock()
    if (!apiBudget(request.ip, now)) return reply.code(429).send({ error: 'Limite de consultas.' })
    if (path === '/api/login' || path === '/api/mode' || config.demo) return
    const session = identity.session(request, now)
    if (!session) return reply.code(401).send({ error: 'Sessão encerrada.' })
    if (request.method !== 'GET' && request.method !== 'HEAD' && request.headers['x-csrf-token'] !== session.csrf) {
      return reply.code(403).send({ error: 'Validação CSRF falhou.' })
    }
    if (request.headers['x-user-active'] === '1' || request.method === 'POST') session.touch()
    sessions.set(request, session)
  })

  app.get('/api/mode', async () => ({ demo: config.demo }))
  app.post<{ Body: { name: string; password: string } }>('/api/login', {
    schema: { body: { type: 'object', additionalProperties: false, required: ['name', 'password'],
      properties: { name: { type: 'string', minLength: 1, maxLength: 64 }, password: { type: 'string', minLength: 1, maxLength: 256 } } } },
  }, async (request, reply) => {
    if (config.demo) return reply.code(404).send()
    if (!loginBudget(request.ip, clock())) return reply.code(429).send({ error: 'Muitas tentativas. Aguarde um minuto.' })
    if (Buffer.byteLength(request.body.password) > 256) return reply.code(400).send({ error: 'Requisição inválida.' })
    return identity.login(request.body.name, request.body.password, request, reply, clock())
  })
  app.post('/api/logout', async (request, reply) => {
    const session = sessions.get(request)
    return session ? identity.logout(session.key, reply) : reply.code(204).send()
  })
  app.get('/api/state', async request => ({
    demo: config.demo, csrf: sessions.get(request)?.csrf ?? null,
    source: config.demo ? 'Amostra fictícia' : 'Linux · escopo visível ao processo',
    sampleAgeMs: sample ? Math.max(0, clock() - sample.at) : null,
    sample, stale: !sample || clock() - sample.at > 15_000,
    services: services.map(id => serviceState.get(id) ?? { id, at: null }),
    incidents: store.incidents(clock()), containers,
  }))
  app.get('/api/system', async () => ({
    scope: config.demo ? 'fixture' : 'process-visible',
    system: config.demo ? null : { os: 'Linux', kernel: release(), architecture: arch(), logicalCpuAvailable: availableParallelism(),
      processMemoryLimit: process.constrainedMemory() || null },
    sample: sample && { at: sample.at, uptime: sample.uptime, memory: sample.memory, swap: sample.swap,
      memoryCacheBytes: sample.memoryCacheBytes ?? null, memoryPressureAvg10: sample.memoryPressureAvg10 ?? null,
      iowait: sample.iowait ?? null, steal: sample.steal ?? null, disks: sample.disks, network: sample.network.map(nic => nic.name) },
    collector: { resourceIntervalMs: interval, serviceIntervalMs: serviceInterval, serviceConcurrency: 4, serviceTimeoutMs: 4500 },
  }))
  app.get('/api/alerts', async () => {
    const now = clock()
    return store.incidents(now).filter(item => item.resolved === null).map(item => ({
      ...item, acknowledged: item.acknowledged ?? null, silenced: (item.silencedUntil ?? 0) > now,
    }))
  })
  app.get('/api/security', async () => ({
    demo: config.demo, bind: '127.0.0.1', transport: config.origin.startsWith('https:') ? 'https-proxy' : 'http-loopback',
    targets: config.demo ? [] : config.services.map(target => ({ id: target.id, policy: target.privateIp ? 'explicit-address' : 'public' })),
  }))
  app.get('/api/settings', async () => ({
    mounts: config.demo ? ['/'] : config.mounts,
    interfaces: config.demo ? ['eth0'] : config.interfaces,
    services, netdata: config.demo || Boolean(config.netdata), limits, rules: config.rules ?? {}, retentionDays: config.retentionDays ?? 30, databaseBudgetMiB,
  }))

  app.get<{ Querystring: { range?: string; key?: string } }>('/api/history', {
    schema: { querystring: { type: 'object', additionalProperties: false, properties: {
      range: { type: 'string', enum: ['1h', '6h', '24h', '7d', '30d'] },
      key: { type: 'string', maxLength: 215 },
    } } },
  }, async request => {
    const ranges: Record<string, number> = { '1h': 60 * minute, '6h': 360 * minute, '24h': day, '7d': 7 * day, '30d': 30 * day }
    const duration = ranges[request.query.range ?? '1h']
    const resolution = duration >= 7 * day ? 5 * minute : minute
    const step = duration > 7 * day ? 30 * minute : duration >= 7 * day ? 10 * minute : resolution
    const now = clock()
    const key = request.query.key
    const from = Math.floor((now - duration) / step) * step
    // Bound API responses even when an operator configures every supported mount and NIC.
    const keys = key ? [key] : ['cpu', 'memory']
    const points = store.history(resolution, step, from, now, keys)
    const expectedBuckets = Math.floor((now - from) / step) + 1
    return { from, to: now, step, kind: 'aggregated', points, coverage: keys.map(key => {
      const rows = points.filter(point => point.key === key)
      const count = rows.reduce((total, row) => total + row.count, 0)
      return { key, expectedBuckets, observedBuckets: rows.length, count,
        min: count ? Math.min(...rows.map(row => row.min)) : null,
        max: count ? Math.max(...rows.map(row => row.max)) : null,
        avg: count ? rows.reduce((sum, row) => sum + row.avg * row.count, 0) / count : null }
    }) }
  })
  app.get<{ Params: { id: string }; Querystring: { to?: string; before?: string } }>('/api/services/:id', {
    schema: { querystring: { type: 'object', additionalProperties: false, properties: {
      to: { type: 'string', pattern: '^[0-9]{1,15}$' }, before: { type: 'string', pattern: '^[0-9]{1,15}$' },
    } } },
  }, async (request, reply) => {
    if (!services.includes(request.params.id)) return reply.code(404).send()
    const now = clock()
    const to = request.query.to === undefined ? now : Number(request.query.to)
    const before = request.query.before === undefined ? undefined : Number(request.query.before)
    if (to > now || to < now - 30 * day ||
        (before !== undefined && (request.query.to === undefined || before <= to - day || before > to))) {
      return reply.code(400).send({ error: 'Janela ou cursor inválido.' })
    }
    return store.checkHistory(request.params.id, to, before)
  })

  studio(app, store, config, clock, () => sample, services)

  const dist = resolve(import.meta.dirname, '../../dist')
  app.get('/', async (_request, reply) => {
    const html = await readFile(resolve(dist, 'index.html')).catch(() => null)
    return html ? reply.type('text/html; charset=utf-8').send(html) : reply.code(503).type('text/plain').send('Execute npm run build.')
  })
  app.get<{ Params: { name: string } }>('/assets/:name', async (request, reply) => {
    const name = request.params.name
    if (!/^[\w-]+\.(js|css)$/.test(name)) return reply.code(404).send()
    const asset = await readFile(resolve(dist, 'assets', name)).catch(() => null)
    return asset ? reply.header('Cache-Control', 'public, max-age=31536000, immutable')
      .type(name.endsWith('.js') ? 'text/javascript; charset=utf-8' : 'text/css; charset=utf-8').send(asset)
      : reply.code(404).send()
  })
  app.setNotFoundHandler((_request, reply) => reply.code(404).send({ error: 'Rota indisponível.' }))
  return { app, store }
}
