import Fastify from 'fastify'
import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { linuxCollector } from './collector.ts'
import { type Config } from './config.ts'
import { day, minute, openStore } from './store.ts'
import { auth, rateLimiter } from './auth.ts'
import { alerts } from './alerts.ts'
import { probe } from './probe.ts'
import { netdata } from './netdata.ts'
import { demoContainers, demoSample } from './demo.ts'
import { limits, type Containers, type Sample, type Service } from '../../packages/shared/model.ts'

export function makeApp(config: Config, clock = Date.now) {
  const app = Fastify({ bodyLimit: 4096, trustProxy: false, logger: false, requestTimeout: 10_000,
    connectionTimeout: 15_000, ajv: { customOptions: { removeAdditional: false, coerceTypes: false } } })
  const store = openStore(config.db)
  const identity = auth(store, config.origin.startsWith('https:'))
  const alert = alerts(store)
  const loginBudget = rateLimiter(8, minute)
  const apiBudget = rateLimiter(300, minute)
  const readLinux = linuxCollector(config.mounts, config.interfaces)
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
      if (active.has(task)) return
      active.add(task)
      const job = Promise.resolve().then(task).catch(warn).finally(() => {
        active.delete(task)
        jobs.delete(job)
      })
      jobs.add(job)
    }
    run()
    timers.push(setInterval(run, interval))
  }

  function recordService(id: string, result: Awaited<ReturnType<typeof probe>>, at: number) {
    const last = serviceState.get(id)
    const failures = result.ok ? 0 : ((last && at - last.at <= 40_000 ? last.failures : 0) + 1)
    store.transaction(() => {
      store.addCheck({ ...result, id, failures, at, checks: 0, successes: 0 })
      alert.observe(`http:${id}`, failures, at, limits.http, true)
    })
    const latest = store.service(id, at)
    if (latest) serviceState.set(id, latest)
  }

  function fixtures(now: number) {
    for (let index = 360; index >= 1; index--) {
      const at = now - index * minute
      if (index > 13 && index < 20) continue
      store.record(demoSample(at))
    }
    for (let index = 59; index >= 0; index--) {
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
      sample = config.demo ? demoSample(clock()) : await readLinux()
      store.record(sample)
      alert.sample(sample, config.demo ? ['/'] : config.mounts)
    }, 5000)
    if (!config.demo && config.services.length) schedule(async () => {
      const at = clock()
      for (let index = 0; index < config.services.length; index += 4) {
        await Promise.all(config.services.slice(index, index + 4).map(async target => recordService(target.id, await probe(target), at)))
      }
    }, 30_000)
    if (!config.demo && config.netdata) schedule(async () => { containers = await netdata(config.netdata) }, 30_000)
    schedule(async () => store.prune(clock()), day)
  })
  app.addHook('preClose', async () => {
    timers.forEach(clearInterval)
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
    source: config.demo ? 'Amostra fictícia' : 'Linux · /proc e statfs',
    sample, stale: !sample || clock() - sample.at > 15_000,
    services: services.map(id => serviceState.get(id) ?? { id, at: null }),
    incidents: store.incidents(clock()), containers,
  }))
  app.get('/api/settings', async () => ({
    mounts: config.demo ? ['/'] : config.mounts,
    interfaces: config.demo ? ['eth0'] : config.interfaces,
    services, netdata: config.demo || Boolean(config.netdata), limits,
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
    return { from, to: now, step, points: store.history(resolution, step, from, now, key ? [key] : ['cpu', 'memory']) }
  })
  app.get<{ Params: { id: string } }>('/api/services/:id', async (request, reply) => {
    if (!services.includes(request.params.id)) return reply.code(404).send()
    return { checks: store.checkHistory(request.params.id, clock()) }
  })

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
