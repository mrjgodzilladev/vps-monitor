import { mkdtemp, readFile, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { monitorEventLoopDelay } from 'node:perf_hooks'
import { linuxCollector } from '../apps/server/collector.ts'
import { serviceInterval } from '../packages/shared/model.ts'
import { makeApp } from '../apps/server/app.ts'
import { createAccount } from '../apps/server/auth.ts'

const services = Number(process.env.VPS_BENCH_SERVICES ?? 0)
if (!Number.isInteger(services) || services < 0 || services > 16) throw new Error('Use entre 0 e 16 serviços.')
const fixture = process.env.VPS_BENCH_FIXTURE === '1' || services > 0
const collector = linuxCollector([], ['eth0'], 'tests/fixtures/proc')
const collectionMs: number[] = []
const delay = monitorEventLoopDelay({ resolution: 10 })
const runTick = new Map<number, () => Promise<void> | undefined>()
const dir = await mkdtemp(join(tmpdir(), 'vps-bench-'))
const db = join(dir, 'monitor.sqlite')
const origin = 'http://127.0.0.1:4310'
const targets = Array.from({ length: services }, (_, index) => ({ id: 'fixture-' + index, url: 'http://fixture.test/' }))
const { app, store } = makeApp({ db, origin, port: 4310, demo: false, mounts: fixture ? [] : ['/'], interfaces: [], services: targets },
  Date.now, fixture ? {
    collect: async signal => {
      const start = performance.now()
      const sample = await collector(signal)
      collectionMs.push(performance.now() - start)
      return sample
    },
    check: async () => ({ ok: true, status: 200, latency: 25 }),
    registerTick: (interval, tick) => runTick.set(interval, tick),
  } : {})
const quantile = (times: number[], fraction: number) => [...times].sort((a, b) => a - b)[Math.ceil(times.length * fraction) - 1] ?? null
try {
  const name = 'bench'
  const password = 'fixture-password-for-bench'
  await createAccount(store, name, password)
  await app.ready()
  await new Promise(resolve => setTimeout(resolve, 1000))
  const used = process.cpuUsage()
  const since = performance.now()
  const idleMs = Number(process.env.VPS_BENCH_IDLE_MS ?? 15000)
  if (!Number.isSafeInteger(idleMs) || idleMs < 5000 || idleMs > 300_000) throw new Error('Intervalo inválido.')
  let periodic: NodeJS.Timeout | undefined
  delay.enable()
  try {
    if (fixture) periodic = setInterval(() => void runTick.get(5000)?.(), 5000)
    await new Promise(resolve => setTimeout(resolve, idleMs))
  } finally { clearInterval(periodic) }
  const cpu = process.cpuUsage(used)
  const idle = { durationMs: Math.round(performance.now() - since), rssMiB: process.memoryUsage.rss() / 1024 ** 2,
    cpuPercentOfCore: (cpu.user + cpu.system) / ((performance.now() - since) * 10) }

  const smaps = await readFile('/proc/self/smaps_rollup', 'utf8').catch(() => '')
  const pss = smaps.match(/^Pss:\s+(\d+) kB$/m)?.[1]
  const beforeSeed = { sqliteBytes: (await stat(db)).size, walBytes: (await stat(db + '-wal')).size }
  if (fixture) for (let index = 0; index < 30; index++) await runTick.get(5000)?.()

  // Fill one hour of CPU and RAM buckets to exercise a typical history query.
  const real = (await app.inject({ url: '/api/mode' })).json()
  if (real.demo) throw new Error('O benchmark requer coleta Linux.')
  const now = Date.now()
  const insert = store.db.prepare('INSERT OR IGNORE INTO metrics VALUES (60000, ?, ?, ?, ?, ?, ?)')
  store.transaction(() => {
    for (const target of targets) for (let index = 1; index < 2880; index++) {
      store.addCheck({ id: target.id, at: now - index * serviceInterval, ok: true, status: 200,
        latency: 25, failures: 0, successes: 0, checks: 0 })
    }
    for (let i = 0; i < 60; i++) {
      const at = Math.floor(now / 60000) * 60000 - i * 60000
      insert.run(at, 'cpu', 10, 40, 250, 10)
      insert.run(at, 'memory', 40, 65, 600, 10)
    }
  })
  const login = await app.inject({ method: 'POST', url: '/api/login', headers: { origin }, payload: { name, password } })
  if (login.statusCode !== 200) throw new Error('Login do benchmark falhou.')
  const cookie = String(login.headers['set-cookie']).split(';')[0]
  const queries = ['/api/state', '/api/history?range=1h']
  if (services) queries.push('/api/services/fixture-0', '/api/report')
  const timings: Record<string, { count: number; p50Ms: number | null; p95Ms: number | null }> = {}
  for (const url of queries) {
    const times: number[] = []
    for (let index = 0; index < (services ? 70 : 120); index++) {
      const start = performance.now()
      const response = await app.inject({ url, headers: { cookie } })
      if (response.statusCode !== 200) throw new Error('Consulta do benchmark falhou.')
      if (index >= 20) times.push(performance.now() - start)
    }
    timings[url] = { count: times.length, p50Ms: quantile(times, .5), p95Ms: quantile(times, .95) }
  }
  await new Promise<void>(done => setTimeout(done, 20))
  delay.disable()
  console.log(JSON.stringify({ node: process.version, fixture, services, idle: { ...idle, pssMiB: pss ? Number(pss) / 1024 : null },
    collection: { count: collectionMs.length, p50Ms: quantile(collectionMs, .5), p95Ms: quantile(collectionMs, .95) },
    eventLoop: { sampleResolutionMs: 10, p95Ms: delay.percentile(95) / 1e6, maxMs: delay.max / 1e6 }, timings, beforeSeed,
    sqliteBytes: (await stat(db)).size, walBytes: (await stat(db + '-wal')).size }, null, 2))
} finally {
  await app.close()
  await rm(dir, { recursive: true, force: true })
}
