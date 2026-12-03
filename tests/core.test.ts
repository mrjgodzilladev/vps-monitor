import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createServer } from 'node:http'
import { linuxCollector, parseCpu, cpuUsage, parseMemory, parseNetwork, networkRate, collectDisks } from '../apps/server/collector.ts'
import { openStore, minute, day } from '../apps/server/store.ts'
import { alerts } from '../apps/server/alerts.ts'
import { demoSample } from '../apps/server/demo.ts'
import { allowedAddress, pinAddress, probe, targetUrl, fetchTarget } from '../apps/server/probe.ts'
import { netdata } from '../apps/server/netdata.ts'
import { copyDatabase } from '../apps/server/recovery.ts'

const proc = join(import.meta.dirname, 'fixtures/proc')
test('Linux fixture: RAM disponível, swap, load, uptime, discos e rede autorizada', async () => {
  const sample = await linuxCollector(['/', '/proc'], ['eth0'], proc)()
  assert.equal(sample.cpu, null)
  assert.deepEqual(sample.memory, { total: 12 * 1024 ** 3, available: 4 * 1024 ** 3, used: 8 * 1024 ** 3 })
  assert.equal(sample.swap?.used, 1024 ** 3)
  assert.deepEqual(sample.load, [1.25, 1, .75])
  assert.equal(sample.uptime, 640.12)
  assert.deepEqual(sample.network, [{ name: 'eth0', rx: '90071992547409940', tx: '90071992547409930', down: null, up: null }])
  assert.deepEqual(sample.disks, [])
})
test('CPU usa deltas, exclui duplicação de guest e trata regressões', async () => {
  const before = parseCpu(await readFile(join(proc, 'stat'), 'utf8'))
  const after = parseCpu('cpu  110 10 30 425 25 0 0 0 15 1')
  assert.equal(cpuUsage(before, after), 40)
  assert.equal(cpuUsage(after, before), null)
  assert.equal(cpuUsage(before, before), null)
  assert.equal(parseCpu('cpu  1 2 x 4'), null)
})
test('RAM segue fallback e rejeita campos inconsistentes', () => {
  assert.deepEqual(parseMemory('MemTotal: 100 kB\nMemFree: 11 kB\nBuffers: 2 kB\nCached: 20 kB\nSReclaimable: 4 kB\nShmem: 1 kB').memory,
    { total: 102400, available: 36864, used: 65536 })
  assert.deepEqual(parseMemory('MemTotal: 30 kB\nMemAvailable: 50 kB'), { memory: null, swap: null })
})
test('Rede preserva contadores grandes, rejeita linhas incompletas e detecta reset', () => {
  const readings = parseNetwork(' eth0: 90071992547409939 1 0 0 0 0 0 0 90071992547409937 1 0 0 0 0 0 0\n bad: 1')
  const before = readings.get('eth0')!
  const after = { rx: before.rx + 5n, tx: before.tx + 1n }
  assert.deepEqual(networkRate(before, after, 2.5), { down: 2, up: .4 })
  assert.deepEqual(networkRate(after, before, 2.5), { down: null, up: null })
  assert.deepEqual(networkRate(undefined, before, 2.5), { down: null, up: null })
  assert.equal(readings.has('bad'), false)
})
test('Linux real coleta sem depender de privilégios administrativos', { skip: process.platform !== 'linux' }, async () => {
  const collect = linuxCollector(['/'], [])
  const first = await collect()
  assert.equal(first.cpu, null)
  assert.ok(first.memory && first.uptime && first.load)
  await new Promise(resolve => setTimeout(resolve, 80))
  const second = await collect()
  assert.ok(second.cpu !== null && second.cpu >= 0 && second.cpu <= 100)
})
test('Montagens aceitas deduplicam o identificador do filesystem', async () => {
  const disk = await collectDisks('1 0 8:1 / / rw - ext4 disk rw\n2 0 8:1 / /tmp rw - ext4 disk rw', ['/', '/tmp'])
  assert.equal(disk.length, 1)
  assert.equal(disk[0].used + disk[0].free, disk[0].total)
  assert.ok(disk[0].available <= disk[0].free)
})
test('Agregação ponderada, ausência de lacunas artificiais e retenção por resolução', () => {
  const store = openStore(':memory:')
  try {
    const now = 60 * day
    const at = now - 500 * minute
    for (const [offset, cpu] of [[0, 20], [5, 30], [60, 100], [300, 70], [420, null]] as const) {
      store.record({ ...demoSample(at + offset * 1000), cpu })
    }
    store.record({ ...demoSample(now - 8 * day), cpu: 50 })
    store.record({ ...demoSample(now - 31 * day), cpu: 60 })
    const [point] = store.history(minute, 5 * minute, at, at + 5 * minute - 1, ['cpu'])
    assert.deepEqual(point, { key: 'cpu', at, min: 20, max: 100, avg: 50, count: 3 })
    assert.equal(store.history(minute, minute, at + 6 * minute, now, ['cpu']).length, 0)
    store.prune(now)
    assert.equal(store.history(minute, minute, 0, at - 1, ['cpu']).length, 0)
    assert.equal(store.history(5 * minute, 5 * minute, 0, at - 1, ['cpu']).length, 1)
  } finally { store.db.close() }
})
test('Alertas respeitam duração, recuperação confirmada, histerese e deduplicação', () => {
  const store = openStore(':memory:')
  try {
    const policy = alerts(store)
    const now = 60 * day
    const limits = [75, 90] as const
    for (const offset of [0, 5000, 10_000]) policy.observe('cpu', 91, now + offset, limits)
    assert.equal(store.incident('cpu'), undefined)
    policy.observe('cpu', 91, now + 15_000, limits)
    const incident = store.incident('cpu')!
    assert.equal(incident.severity, 'critical')
    policy.observe('cpu', 86, now + 20_000, limits)
    policy.observe('cpu', null, now + 25_000, limits)
    assert.equal(store.incident('cpu')?.id, incident.id)
    for (const offset of [30_000, 35_000, 40_000, 45_000]) policy.observe('cpu', 69, now + offset, limits)
    assert.equal(store.incident('cpu'), undefined)
    assert.equal(store.incidents(now + 45_000).length, 1)
    assert.equal(store.incidents(now + 45_000)[0].resolved, now + 45_000)
    policy.observe('http:test', 2, now, [2, 3], true)
    policy.observe('http:test', 3, now + 30_000, [2, 3], true)
    assert.equal(store.incident('http:test')?.severity, 'critical')
    policy.observe('http:test', 0, now + 60_000, [2, 3], true)
    assert.ok(store.incident('http:test'))
    policy.observe('http:test', 0, now + 90_000, [2, 3], true)
    assert.equal(store.incident('http:test'), undefined)
  } finally { store.db.close() }
})
test('Política de destinos rejeita metadados, DNS misto e portas não autorizadas', async () => {
  assert.equal(allowedAddress('169.254.169.254', '169.254.169.254'), false)
  assert.equal(allowedAddress('fd00:ec2::254', 'fd00:ec2::254'), false)
  assert.equal(allowedAddress('::ffff:127.0.0.1'), false)
  assert.equal(allowedAddress('127.0.0.1', '127.0.0.1'), true)
  assert.equal(allowedAddress('8.8.8.8'), true)
  assert.throws(() => targetUrl({ id: 'test', url: 'http://example.test:8080' }))
  assert.throws(() => targetUrl({ id: 'test', url: 'file:///dev/null' }))
  const mixed = async () => [{ address: '8.8.8.8', family: 4 }, { address: '10.0.0.1', family: 4 }]
  await assert.rejects(pinAddress('example.test', undefined, mixed))
})
test('HTTP local usa HEAD, reporta status, limita corpo e ignora redirecionamentos', async t => {
  let hits = 0
  const methods: (string | undefined)[] = []
  const server = createServer((request, response) => {
    if (request.url === '/redirect') response.writeHead(302, { Location: '/destination' }).end()
    else if (request.url === '/destination') { hits++; response.end() }
    else if (request.url === '/slow') return
    else {
      methods.push(request.method)
      response.end(request.method === 'HEAD' ? '' : 'x'.repeat(100))
    }
  })
  try {
    await new Promise<void>((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve) })
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EPERM') { t.skip('Sandbox bloqueia bind TCP.'); return }
    throw error
  }
  t.after(() => { server.closeAllConnections(); server.close() })
  const socket = server.address()
  assert.ok(socket && typeof socket === 'object')
  const { port } = socket
  const target = { id: 'test', url: `http://127.0.0.1:${port}`, privateIp: '127.0.0.1', port }
  assert.equal((await probe(target)).status, 200)
  assert.deepEqual(await probe({ ...target, url: target.url + '/redirect' }).then(({ ok, status }) => ({ ok, status })), { ok: false, status: 302 })
  assert.equal(hits, 0)
  await assert.rejects(fetchTarget(target, 8), { message: 'Resposta excedeu limite.' })
  assert.equal((await fetchTarget(target, 100)).body, 'x'.repeat(100))
  assert.deepEqual(methods, ['HEAD', 'GET', 'GET'])
  await assert.rejects(fetchTarget({ ...target, url: target.url + '/slow' }, 0, 50))
})
test('Netdata ausente, catálogo inválido e catálogo com contexto compatível', async () => {
  const target = { id: 'netdata', url: 'http://localhost' }
  assert.equal((await netdata()).state, 'disabled')
  assert.equal((await netdata(target, async () => { throw new Error() })).state, 'unavailable')
  assert.equal((await netdata(target, async () => ({ status: 200, body: '{}', latency: 1 }))).state, 'unavailable')
  const results = await netdata(target, async request => ({ status: 200, latency: 1, body: request.url.includes('charts')
    ? '{"charts":{"cgroup_gateway.cpu":{"context":"cgroup.cpu","units":"%"}}}'
    : '{"data":[[120,1,2]]}' }))
  assert.deepEqual(results.rows, [{ name: 'gateway', context: 'cgroup.cpu', value: 3, unit: '%' }])
})
test('Backup SQLite preserva WAL e restauração revoga sessões', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'vps-test-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const original = join(dir, 'original')
  const backup = join(dir, 'backup')
  const restored = join(dir, 'restored')
  const store = openStore(original)
  try {
    store.db.prepare('INSERT INTO sessions VALUES (?,?,?,?)').run('a', 'b', 1, 1)
    store.record(demoSample(0))
    await copyDatabase(original, backup)
    await assert.rejects(copyDatabase(original, backup))
    await copyDatabase(backup, restored, true)
    const verified = openStore(restored)
    try {
      assert.equal(verified.db.prepare('SELECT count(*) n FROM sessions').get()?.n, 0)
      assert.equal(verified.history(minute, minute, 0, minute, ['cpu']).length, 1)
    } finally { verified.db.close() }
  } finally { store.db.close() }
})
