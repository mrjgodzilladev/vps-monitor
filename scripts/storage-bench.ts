import { mkdtemp, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { day, minute, openStore } from '../apps/server/store.ts'
import { serviceInterval } from '../packages/shared/model.ts'

const dir = await mkdtemp(join(tmpdir(), 'vps-storage-'))
const db = join(dir, 'monitor.sqlite')
const store = openStore(db)
const maximumServices = 16
const metricKeys = 32
const days = 30
const then = performance.now()
const start = 100 * day
const insertMetric = store.db.prepare('INSERT INTO metrics VALUES (?, ?, ?, 10, 20, 150, 10)')
const snapshots = []
try {
  for (let index = 0; index < days; index++) {
    const from = start + index * day
    store.transaction(() => {
      for (let service = 0; service < maximumServices; service++) {
        for (let at = from; at < from + day; at += serviceInterval) store.addCheck({
          id: 'fixture-' + service, at, ok: true, status: 200, latency: 25, failures: 0, checks: 0, successes: 0,
        })
      }
      for (const resolution of index >= days - 7 ? [minute, 5 * minute] : [5 * minute]) {
        for (let at = from; at < from + day; at += resolution) {
          for (let metric = 0; metric < metricKeys; metric++) insertMetric.run(resolution, at, 'fixture:' + metric)
        }
      }
    })
    if ([0, 6, 13, 29].includes(index)) {
      store.db.exec('PRAGMA wal_checkpoint(PASSIVE)')
      snapshots.push({ days: index + 1, dbBytes: (await stat(db)).size, walBytes: (await stat(db + '-wal')).size })
    }
  }
  console.log(JSON.stringify({ node: process.version, method: 'seeded retention shape, not real-time',
    maximumServices, metricKeys, snapshots, elapsedMs: Math.round(performance.now() - then),
    counts: { checks: store.db.prepare('SELECT count(*) AS total FROM checks').get()?.total,
      metrics: store.db.prepare('SELECT count(*) AS total FROM metrics').get()?.total } }, null, 2))
} finally {
  store.db.close()
  await rm(dir, { recursive: true, force: true })
}
