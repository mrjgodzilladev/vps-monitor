import { DatabaseSync } from 'node:sqlite'
import type { CheckRow, Incident, Point, Sample, Service, ServiceHistory } from '../../packages/shared/model.ts'
import { percent, serviceInterval } from '../../packages/shared/model.ts'

export const minute = 60_000
export const day = 1440 * minute
export const applicationId = 0x5650534d
export const schemaVersion = 2
export const databaseBudgetMiB = 384

export function openStore(path: string) {
  const db = new DatabaseSync(path)
  try {
    db.exec('PRAGMA busy_timeout=5000; PRAGMA trusted_schema=OFF; BEGIN IMMEDIATE;')
    const version = Number(db.prepare('PRAGMA user_version').get()?.user_version)
    const identity = Number(db.prepare('PRAGMA application_id').get()?.application_id)
    if (version > schemaVersion || (version && identity !== applicationId)) throw new Error('Banco incompatível.')
    if (version === 0) db.exec(`
      CREATE TABLE account (id INTEGER PRIMARY KEY CHECK(id=1), name TEXT NOT NULL, salt TEXT NOT NULL, hash TEXT NOT NULL) STRICT;
      CREATE TABLE sessions (token TEXT PRIMARY KEY, csrf TEXT NOT NULL, created INTEGER NOT NULL, seen INTEGER NOT NULL) STRICT;
      CREATE INDEX sessions_seen ON sessions(seen);
      CREATE TABLE metrics (resolution INTEGER NOT NULL, at INTEGER NOT NULL, key TEXT NOT NULL,
        min REAL NOT NULL, max REAL NOT NULL, sum REAL NOT NULL, count INTEGER NOT NULL,
        PRIMARY KEY(resolution, at, key)) STRICT, WITHOUT ROWID;
      CREATE TABLE incidents (id INTEGER PRIMARY KEY, key TEXT NOT NULL, severity TEXT NOT NULL,
        started INTEGER NOT NULL, updated INTEGER NOT NULL, resolved INTEGER, value REAL NOT NULL, threshold REAL NOT NULL) STRICT;
      CREATE UNIQUE INDEX incident_active ON incidents(key) WHERE resolved IS NULL;
      CREATE INDEX incident_started ON incidents(started DESC);
      CREATE TABLE checks (id TEXT NOT NULL, at INTEGER NOT NULL, ok INTEGER NOT NULL,
        status INTEGER, latency REAL NOT NULL, failures INTEGER NOT NULL, PRIMARY KEY(id, at)) STRICT, WITHOUT ROWID;
      CREATE INDEX checks_at ON checks(at);
      PRAGMA application_id=${applicationId}; PRAGMA user_version=1;
    `)
    if (version < 2) db.exec(`
      ALTER TABLE incidents ADD COLUMN reason TEXT;
      ALTER TABLE checks ADD COLUMN tlsExpiry INTEGER;
      ALTER TABLE incidents ADD COLUMN acknowledged INTEGER;
      ALTER TABLE incidents ADD COLUMN silencedUntil INTEGER;
      CREATE TABLE incident_notes (id INTEGER PRIMARY KEY, incident INTEGER NOT NULL REFERENCES incidents(id) ON DELETE CASCADE,
        at INTEGER NOT NULL, text TEXT NOT NULL) STRICT;
      CREATE INDEX incident_notes_by_incident ON incident_notes(incident, id);
      CREATE INDEX incidents_resolved ON incidents(resolved);
      CREATE TABLE plans (name TEXT PRIMARY KEY, reserve REAL NOT NULL, cpu REAL NOT NULL, ramMiB REAL NOT NULL, diskGiB REAL NOT NULL) STRICT;
      PRAGMA user_version=2;
    `)
    db.exec('COMMIT; PRAGMA foreign_keys=ON; PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL; PRAGMA journal_size_limit=16777216;')
    const pageSize = Number(db.prepare('PRAGMA page_size').get()?.page_size)
    db.exec(`PRAGMA max_page_count=${Math.floor(databaseBudgetMiB * 2 ** 20 / pageSize)}`)
  } catch (error) {
    db.close()
    throw error
  }

  const write = db.prepare(`INSERT INTO metrics VALUES (?, ?, ?, ?, ?, ?, 1)
    ON CONFLICT(resolution, at, key) DO UPDATE SET
      min=min(min, excluded.min), max=max(max, excluded.max), sum=sum+excluded.sum, count=count+1`)
  const series = db.prepare(`SELECT (at / CAST(? AS INTEGER)) * CAST(? AS INTEGER) AS bucket, key, min(min) AS min,
      max(max) AS max, sum(sum)/sum(count) AS avg, sum(count) AS count
    FROM metrics WHERE resolution=? AND key=? AND at>=? AND at<=? GROUP BY bucket ORDER BY bucket LIMIT 1500`)
  const checks = db.prepare('INSERT INTO checks VALUES (?, ?, ?, ?, ?, ?, ?)')
  const pageSize = 120
  const slotsPerBucket = 30
  const recentChecks = db.prepare('SELECT at,ok,status,latency FROM checks WHERE id=? AND at>? AND at<=? AND at<? ORDER BY at DESC LIMIT ?')
  const checkBuckets = db.prepare(`SELECT
    CAST((at - ? - 1) / ${serviceInterval * slotsPerBucket} AS INTEGER) AS bucket,
    count(*) AS checks, sum(ok) AS successes,
    count(DISTINCT CAST((at - ? - 1) / ${serviceInterval} AS INTEGER)) AS observedSlots,
    avg(latency) AS avgLatency
    FROM checks WHERE id=? AND at>? AND at<=? GROUP BY bucket ORDER BY bucket`)
  const availability = db.prepare('SELECT count(*) AS checks, coalesce(sum(ok),0) AS successes FROM checks WHERE id=? AND at>? AND at<=?')
  const lastCheck = db.prepare('SELECT at,ok,status,latency,failures,tlsExpiry FROM checks WHERE id=? AND at<=? ORDER BY at DESC LIMIT 1')
  const current = db.prepare('SELECT * FROM incidents WHERE key=? AND resolved IS NULL')
  const incidents = db.prepare('SELECT * FROM incidents WHERE resolved IS NULL OR resolved>=? ORDER BY resolved IS NOT NULL, started DESC LIMIT 200')

  function transaction<T>(work: () => T) {
    db.exec('BEGIN IMMEDIATE')
    try {
      const result = work()
      db.exec('COMMIT')
      return result
    } catch (error) {
      try { db.exec('ROLLBACK') } catch { /* SQLite may already have rolled back a failed write. */ }
      throw error
    }
  }

  return {
    db, transaction,
    record(sample: Sample) {
      const values: [string, number | null][] = [
        ['cpu', sample.cpu], ['iowait', sample.iowait ?? null], ['steal', sample.steal ?? null], ['memory', percent(sample.memory)], ['swap', percent(sample.swap)],
        ...sample.disks.map((disk): [string, number | null] => [`disk:${disk.mount}`, percent(disk)]),
        ...sample.network.flatMap((nic): [string, number | null][] => [[`down:${nic.name}`, nic.down], [`up:${nic.name}`, nic.up]]),
        ...[1, 5, 15].map((interval, index): [string, number | null] => [`load:${interval}`, sample.load?.[index] ?? null]),
      ]
      transaction(() => {
        for (const step of [minute, 5 * minute]) {
          const bucket = Math.floor(sample.at / step) * step
          for (const [key, value] of values) {
            if (value !== null && Number.isFinite(value)) write.run(step, bucket, key, value, value, value)
          }
        }
      })
    },
    history(resolution: number, step: number, from: number, to: number, keys: string[]) {
      return keys.flatMap(key => series.all(step, step, resolution, key, from, to)
        .map(({ bucket, ...point }) => ({ ...point, at: bucket }) as Point))
    },
    addCheck(service: Service) { checks.run(service.id, service.at, Number(service.ok), service.status, service.latency, service.failures, service.tlsExpiry ?? null) },
    checkHistory(id: string, to: number, before = to + 1): ServiceHistory {
      const from = to - day
      const expectedSlots = day / serviceInterval
      const rows = recentChecks.all(id, from, to, before, pageSize + 1) as unknown as CheckRow[]
      const checks = rows.slice(0, pageSize)
      const byBucket = new Map(checkBuckets.all(from, from, id, from, to).map(row => [row.bucket, row]))
      const summary = { checks: 0, successes: 0, observedSlots: 0, expectedSlots, missingSlots: expectedSlots, availability: null as number | null }
      const buckets = Array.from({ length: expectedSlots / slotsPerBucket }, (_, index) => {
        const row = byBucket.get(index)
        const bucket = { at: from + index * serviceInterval * slotsPerBucket, checks: Number(row?.checks ?? 0),
          successes: Number(row?.successes ?? 0), observedSlots: Number(row?.observedSlots ?? 0),
          avgLatency: row ? Number(row.avgLatency) : null }
        summary.checks += bucket.checks
        summary.successes += bucket.successes
        summary.observedSlots += bucket.observedSlots
        return bucket
      })
      summary.missingSlots -= summary.observedSlots
      if (summary.checks) summary.availability = summary.successes / summary.checks
      return { from, to, nextBefore: rows.length > pageSize ? checks.at(-1)!.at : null, checks, summary, buckets }
    },
    service(id: string, now: number) {
      const last = lastCheck.get(id, now)
      return last ? { ...last, ok: last.ok === 1, id, ...availability.get(id, now - day, now) } as Service : null
    },
    incident(key: string) { return current.get(key) as Incident | undefined },
    incidents(now: number) { return incidents.all(now - 30 * day) as unknown as Incident[] },
    pruneBatch(now: number, retentionDays: number) {
      const retention = now - retentionDays * day
      return transaction(() => {
        const remove = db.prepare('DELETE FROM metrics WHERE (resolution,at,key) IN (SELECT resolution,at,key FROM metrics WHERE resolution=? AND at<? LIMIT 1000)')
        const fine = remove.run(minute, Math.max(retention, now - 7 * day))
        const coarse = remove.run(5 * minute, retention)
        const checks = db.prepare('DELETE FROM checks WHERE (id,at) IN (SELECT id,at FROM checks WHERE at<? LIMIT 1000)').run(retention)
        const incidents = db.prepare('DELETE FROM incidents WHERE id IN (SELECT id FROM incidents WHERE resolved<? LIMIT 250)').run(retention)
        return [fine, coarse, checks].some(result => Number(result.changes) === 1000) || Number(incidents.changes) === 250
      })
    },
    prune(now: number) {
      transaction(() => {
        const remove = db.prepare('DELETE FROM metrics WHERE resolution=? AND at<?')
        remove.run(minute, now - 7 * day)
        remove.run(5 * minute, now - 30 * day)
        db.prepare('DELETE FROM checks WHERE at<?').run(now - 30 * day)
        db.prepare('DELETE FROM incidents WHERE resolved<?').run(now - 30 * day)
      })
    },
  }
}
export type Store = ReturnType<typeof openStore>
