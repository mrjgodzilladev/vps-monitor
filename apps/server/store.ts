import { DatabaseSync } from 'node:sqlite'
import type { Incident, Point, Sample, Service } from '../../packages/shared/model.ts'
import { percent } from '../../packages/shared/model.ts'

export const minute = 60_000
export const day = 1440 * minute
export const applicationId = 0x5650534d
export const schemaVersion = 1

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
      PRAGMA application_id=${applicationId}; PRAGMA user_version=${schemaVersion};
    `)
    db.exec('COMMIT; PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL;')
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
  const checks = db.prepare('INSERT INTO checks VALUES (?, ?, ?, ?, ?, ?)')
  const recentChecks = db.prepare('SELECT at,ok,status,latency FROM checks WHERE id=? AND at>=? ORDER BY at DESC LIMIT 240')
  const availability = db.prepare('SELECT count(*) AS checks, coalesce(sum(ok),0) AS successes FROM checks WHERE id=? AND at>=?')
  const lastCheck = db.prepare('SELECT at,ok,status,latency,failures FROM checks WHERE id=? ORDER BY at DESC LIMIT 1')
  const current = db.prepare('SELECT * FROM incidents WHERE key=? AND resolved IS NULL')
  const incidents = db.prepare('SELECT * FROM incidents WHERE resolved IS NULL OR resolved>=? ORDER BY resolved IS NOT NULL, started DESC LIMIT 200')

  function transaction<T>(work: () => T) {
    db.exec('BEGIN IMMEDIATE')
    try {
      const result = work()
      db.exec('COMMIT')
      return result
    } catch (error) {
      db.exec('ROLLBACK')
      throw error
    }
  }

  return {
    db, transaction,
    record(sample: Sample) {
      const values: [string, number | null][] = [
        ['cpu', sample.cpu], ['memory', percent(sample.memory)], ['swap', percent(sample.swap)],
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
    addCheck(service: Service) { checks.run(service.id, service.at, Number(service.ok), service.status, service.latency, service.failures) },
    checkHistory(id: string, now: number) { return recentChecks.all(id, now - day) },
    service(id: string, now: number) {
      const last = lastCheck.get(id)
      return last ? { ...last, ok: last.ok === 1, id, ...availability.get(id, now - day) } as Service : null
    },
    incident(key: string) { return current.get(key) as Incident | undefined },
    incidents(now: number) { return incidents.all(now - 30 * day) as unknown as Incident[] },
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
