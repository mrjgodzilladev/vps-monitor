import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { makeApp } from '../apps/server/app.ts'
import { createAccount } from '../apps/server/auth.ts'
import { demoSample } from '../apps/server/demo.ts'
import { day, openStore } from '../apps/server/store.ts'
import { csvCell, project } from '../apps/server/studio.ts'
import { alerts } from '../apps/server/alerts.ts'
import type { ProbeResult } from '../apps/server/probe.ts'

test('Studio: degradação, falha, reconhecimento, recuperação, reinício, 24 h e relatório', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'vps-studio-'))
  const db = join(dir, 'fixture.sqlite')
  const origin = 'http://127.0.0.1:4310'
  const config = { port: 4310, origin, db, mounts: ['/'], interfaces: [], demo: false,
    services: [{ id: 'fixture', url: 'http://127.0.0.1/', privateIp: '127.0.0.1' }] }
  let now = 100 * day
  const ticks = new Map<number, () => Promise<void> | undefined>()
  let response: ProbeResult = { ok: true, status: 200, latency: 34 }
  const sources = { collect: async () => demoSample(now), check: async () => response,
    registerTick: (ms: number, tick: () => Promise<void> | undefined) => ticks.set(ms, tick) }
  let monitor = makeApp(config, () => now, sources)
  const credentials = { name: 'studio', password: 'fixture-studio-integration' }
  let headers: Record<string, string> = {}
  async function login() {
    const result = await monitor.app.inject({ method: 'POST', url: '/api/login', headers: { origin }, payload: credentials })
    assert.equal(result.statusCode, 200)
    headers = { origin, cookie: String(result.headers['set-cookie']).split(';')[0], 'x-csrf-token': result.json().csrf }
  }
  const get = (url: string) => monitor.app.inject({ url, headers })
  const post = (url: string, payload: object) => monitor.app.inject({ method: 'POST', url, headers, payload })
  const state = async () => (await get('/api/state')).json()
  async function tick(result: ProbeResult) {
    now += 30_000
    response = result
    await ticks.get(30_000)!()
    await ticks.get(5000)!()
  }
  try {
    await createAccount(monitor.store, credentials.name, credentials.password)
    await login()
    await tick(response)
    assert.equal((await state()).services[0].ok, true)
    const slow = { ok: true, status: 200, latency: 1250 }
    await tick(slow)
    await tick(slow)
    const warning = monitor.store.incident('http:fixture')!
    assert.equal(warning.reason, 'latency')
    for (let attempt = 0; attempt < 4; attempt++) await tick({ ok: false, status: 503, latency: 20 })
    const active = monitor.store.incident('http:fixture')!
    assert.equal(active.id, warning.id)
    assert.equal(active.severity, 'critical')
    const url = '/api/incidents/' + active.id
    assert.equal((await post(url, { action: 'ack' })).statusCode, 204)
    assert.equal((await post(url, { action: 'silence', minutes: 60 })).statusCode, 204)
    assert.equal((await post(url, { action: 'note', text: 'Recuperação em observação' })).statusCode, 204)
    assert.ok(monitor.store.incident('http:fixture')?.acknowledged)
    for (let attempt = 0; attempt < 2; attempt++) await tick({ ok: true, status: 200, latency: 34 })
    assert.equal(monitor.store.incident('http:fixture'), undefined)
    assert.equal(monitor.store.incidents(now).filter(item => item.key === 'http:fixture').length, 1)
    assert.equal((await post('/api/plans', { name: 'Projeto', reserve: 20, cpu: 5, ramMiB: 256, diskGiB: 2 })).statusCode, 200)

    // Seed the earlier portion without replacing the checks observed by the scheduler.
    monitor.store.transaction(() => {
      for (let i = 12; i < 2880; i++) monitor.store.addCheck({
        id: 'fixture', at: now - i * 30_000, ok: true, status: 200, latency: 34, failures: 0, successes: 0, checks: 0,
      })
    })
    await monitor.app.close()
    monitor = makeApp(config, () => now, sources)
    await login()
    const recovered = monitor.store.incidents(now).find(item => item.id === active.id)!
    assert.equal(recovered.resolved, now)
    assert.ok(recovered.acknowledged)
    assert.ok(recovered.silencedUntil! > now)
    assert.equal((await get(url)).json().notes.length, 1)
    const { summary, checks, nextBefore } = (await get('/api/services/fixture')).json()
    assert.ok(summary.checks > 2800)
    assert.ok(summary.missingSlots > 0)
    assert.equal(checks.length, 120)
    const next = (await get(`/api/services/fixture?to=${now}&before=${nextBefore}`)).json()
    assert.equal(next.summary.checks, summary.checks)
    assert.ok(next.checks[0].at < checks.at(-1).at)
    assert.equal((await get('/api/plans')).json()[0].plan.name, 'Projeto')
    for (const format of ['json', 'md', 'csv']) {
      const report = await get('/api/report?format=' + format)
      assert.equal(report.statusCode, 200)
      assert.match(String(report.headers['content-disposition']), /attachment/)
      assert.ok(report.body.includes('fixture'))
      assert.ok(!report.body.includes('127.0.0.1'))
    }
  } finally {
    await monitor.app.close()
    await rm(dir, { recursive: true, force: true })
  }
})

test('Agendador limita sondas simultâneas, descarta sobreposição e cancela ao fechar', async () => {
  let active = 0
  let max = 0
  let tick: (() => Promise<void> | undefined) | undefined
  const { app } = makeApp({ port: 4310, origin: 'http://127.0.0.1:4310', db: ':memory:', mounts: [], interfaces: [],
    services: Array.from({ length: 8 }, (_, index) => ({ id: String(index), url: 'http://fixture.test' })), demo: false },
  Date.now, {
    collect: async () => demoSample(Date.now()),
    registerTick: (ms, run) => { if (ms === 30_000) tick = run },
    check: async (_target, signal) => {
      max = Math.max(max, ++active)
      await new Promise<void>(resolve => signal!.addEventListener('abort', () => resolve(), { once: true }))
      active--
      return { ok: false, status: null, latency: 0 }
    },
  })
  await app.ready()
  assert.equal(tick?.(), undefined)
  await app.close()
  assert.equal(max, 4)
  assert.equal(active, 0)
  assert.equal(tick?.(), undefined)
})

test('Regra inferior sustenta condição, preserva alerta sem valor e respeita histerese', () => {
  const store = openStore(':memory:')
  try {
    const now = 100 * day
    const { observe } = alerts(store, { cpu: { direction: 'lower', warning: 30, critical: 10, hysteresis: 5, durationMs: 10_000 } })
    const put = (value: number | null, seconds: number) => observe('cpu', value, now + seconds * 1000, [75, 90])
    put(20, 0)
    put(20, 5)
    assert.equal(store.incident('cpu'), undefined)
    put(20, 10)
    put(null, 15)
    put(34, 20)
    assert.equal(store.incident('cpu')?.severity, 'warning')
    put(36, 25)
    put(36, 30)
    put(36, 35)
    assert.equal(store.incident('cpu'), undefined)
  } finally { store.db.close() }
})

test('Migração compatível preserva verificações e incidentes V1', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'vps-migration-'))
  const path = join(dir, 'migration.sqlite')
  try {
    const old = new DatabaseSync(path)
    old.exec(`
      PRAGMA application_id=1448104781;
      PRAGMA user_version=1;
      CREATE TABLE metrics (resolution, at, key, min, max, sum, count, PRIMARY KEY(resolution,at,key));
      CREATE TABLE incidents (id INTEGER PRIMARY KEY, key, severity, started, updated, resolved, value, threshold);
      CREATE TABLE checks (id, at, ok, status, latency, failures, PRIMARY KEY(id, at));
      INSERT INTO incidents VALUES (1, 'http:a', 'warning', 86400000, 86400000, NULL, 2, 2);
      INSERT INTO checks VALUES ('a', 86400000, 0, 503, 80, 2);
    `)
    old.close()
    const store = openStore(path)
    try {
      assert.equal(store.service('a', day)?.status, 503)
      assert.equal(store.incident('http:a')?.acknowledged, null)
      assert.equal(store.db.prepare('PRAGMA user_version').get()?.user_version, 2)
    } finally { store.db.close() }
  } finally { await rm(dir, { recursive: true, force: true }) }
})

test('Planejamento sem amostra e proteção contra fórmulas CSV', () => {
  assert.equal(project(null, { name: 'x', reserve: 0, cpu: 0, ramMiB: 0, diskGiB: 0 }, '/').remaining.ramRemainingMiB, null)
  assert.equal(csvCell('  =SUM(1,2)'), `"'  =SUM(1,2)"`)
  assert.equal(csvCell(-1), '"-1"')
})

test('I/O de disco conserva precisão e ignora dispositivos sem montagem selecionada', async () => {
  const { diskOperations, networkRate } = await import('../apps/server/collector.ts')
  const input = '8 1 sda1 9007199254741001 0 10 0 40 0 100 0 0 0 0\n8 2 sda2 1 0 0 0 1 0 0 0 0 0 0'
  const rows = diskOperations(input, new Set(['8:1']))
  assert.equal(rows.size, 1)
  assert.deepEqual(rows.get('8:1'), { rx: 9007199254741001n, tx: 40n })
  assert.deepEqual(networkRate(rows.get('8:1'), { rx: 9007199254741005n, tx: 42n }, 2), { down: 2, up: 1 })
  assert.deepEqual(networkRate(rows.get('8:1'), { rx: 1n, tx: 0n }, 2), { down: null, up: null })
})
