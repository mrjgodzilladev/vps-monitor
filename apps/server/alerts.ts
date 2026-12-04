import { limits, percent, type Sample } from '../../packages/shared/model.ts'
import type { MetricRule } from './config.ts'
import type { Store } from './store.ts'

type Candidate = { level: number; since: number; last: number; count: number }
export function alerts(store: Store, rules: Record<string, MetricRule> = {}) {
  const pending = new Map<string, Candidate>()
  const update = store.db.prepare('UPDATE incidents SET severity=?, updated=?, value=?, threshold=?, reason=? WHERE id=?')
  const insert = store.db.prepare('INSERT INTO incidents(key,severity,started,updated,value,threshold,reason) VALUES (?,?,?,?,?,?,?)')
  const close = store.db.prepare('UPDATE incidents SET resolved=?, updated=?, value=? WHERE id=?')

  function observe(key: string, value: number | null, at: number, threshold: readonly [number, number], http = false, reason?: string) {
    if (value === null) {
      pending.delete(key)
      return
    }
    const active = store.incident(key)
    const current = active?.severity === 'critical' ? 2 : active ? 1 : 0
    if (active && at < active.updated) return
    const rule = http ? undefined : rules[key.split(':')[0]]
    const [warn, critical] = rule ? [rule.warning, rule.critical] : threshold
    const margin = rule?.hysteresis ?? (http ? 0 : 5)
    const direction = rule?.direction === 'lower' ? -1 : 1
    const level = direction * value >= direction * critical - (current === 2 ? margin : 0) ? 2 :
      direction * value >= direction * warn - (current ? margin : 0) ? 1 : 0
    const severity = level === 2 ? 'critical' : 'warning'
    if (current === level) {
      pending.delete(key)
      if (active) update.run(severity, at, value, level === 2 ? critical : warn, reason ?? null, active.id)
      return
    }
    // HTTP failure counts already encode consecutive checks. Recovery still needs two successes.
    if (http && active && value > 0 && level < current) {
      pending.delete(key)
      return
    }
    const previous = pending.get(key)
    const candidate = previous?.level === level && at > previous.last && at - previous.last <= (http ? 45_000 : 15_000)
      ? { ...previous, count: previous.count + 1, last: at }
      : { level, since: at, last: at, count: 1 }
    pending.set(key, candidate)
    const ready = http ? level > current || candidate.count >= 2 : at - candidate.since >= (rule?.durationMs ?? 15_000)
    if (!ready) return
    pending.delete(key)
    if (active && level === 0) close.run(at, at, value, active.id)
    else if (active) update.run(severity, at, value, level === 2 ? critical : warn, reason ?? null, active.id)
    else insert.run(key, severity, candidate.since, at, value, level === 2 ? critical : warn, reason ?? null)
  }

  return {
    observe,
    sample(sample: Sample, mounts: string[]) {
      observe('cpu', sample.cpu, sample.at, limits.cpu)
      observe('memory', percent(sample.memory), sample.at, limits.memory)
      observe('swap', percent(sample.swap), sample.at, limits.swap)
      for (const mount of mounts) observe(`disk:${mount}`, percent(sample.disks.find(disk => disk.mount === mount) ?? null), sample.at, limits.disk)
    },
  }
}
