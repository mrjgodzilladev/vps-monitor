import { mkdtemp, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { makeApp } from '../apps/server/app.ts'
import { createAccount } from '../apps/server/auth.ts'

const dir = await mkdtemp(join(tmpdir(), 'vps-bench-'))
const db = join(dir, 'monitor.sqlite')
const origin = 'http://127.0.0.1:4310'
const { app, store } = makeApp({ db, origin, port: 4310, demo: false, mounts: ['/'], interfaces: [], services: [] })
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
  await new Promise(resolve => setTimeout(resolve, idleMs))
  const cpu = process.cpuUsage(used)
  const idle = { durationMs: Math.round(performance.now() - since), rssMiB: process.memoryUsage.rss() / 1024 ** 2,
    cpuPercentOfCore: (cpu.user + cpu.system) / ((performance.now() - since) * 10) }

  // Fill one hour of CPU and RAM buckets to exercise a typical history query.
  const real = (await app.inject({ url: '/api/mode' })).json()
  if (real.demo) throw new Error('O benchmark requer coleta Linux.')
  const now = Date.now()
  const insert = store.db.prepare('INSERT OR IGNORE INTO metrics VALUES (60000, ?, ?, ?, ?, ?, ?)')
  store.transaction(() => {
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
  const timings: Record<string, { count: number; p95Ms: number }> = {}
  for (const url of queries) {
    const times: number[] = []
    for (let index = 0; index < 120; index++) {
      const start = performance.now()
      const response = await app.inject({ url, headers: { cookie } })
      if (response.statusCode !== 200) throw new Error('Consulta do benchmark falhou.')
      if (index >= 20) times.push(performance.now() - start)
    }
    times.sort((a, b) => a - b)
    timings[url] = { count: times.length, p95Ms: times[Math.ceil(times.length * 0.95) - 1] }
  }
  console.log(JSON.stringify({ node: process.version, idle, timings,
    sqliteBytes: (await stat(db)).size, walBytes: (await stat(db + '-wal')).size }, null, 2))
} finally {
  await app.close()
  await rm(dir, { recursive: true, force: true })
}
