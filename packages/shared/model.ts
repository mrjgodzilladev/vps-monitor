export type Capacity = { total: number; available: number; used: number }
export type Disk = Capacity & { mount: string; free: number; fs: string; io?: { reads: string; writes: string; readsPerSecond: number | null; writesPerSecond: number | null } }
export type Interface = { name: string; rx: string; tx: string; down: number | null; up: number | null }
export type Sample = {
  at: number; cpu: number | null; memory: Capacity | null; swap: Capacity | null
  memoryCacheBytes?: number | null; memoryPressureAvg10?: number | null
  iowait?: number | null; steal?: number | null
  load: number[] | null; uptime: number | null; disks: Disk[]; network: Interface[]
}
export type Point = { at: number; key: string; min: number; max: number; avg: number; count: number }
export type Incident = {
  id: number; key: string; severity: 'warning' | 'critical'; started: number
  updated: number; resolved: number | null; value: number; threshold: number
  reason?: string | null; acknowledged?: number | null; silencedUntil?: number | null
}
export type Service = {
  id: string; at: number; ok: boolean; status: number | null; latency: number
  tlsExpiry?: number | null; failures: number; checks: number; successes: number
}
export type Containers = {
  state: 'disabled' | 'unavailable' | 'ready'; at: number | null
  rows: { name: string; context: string; unit: string; value: number }[]
}
export const percent = (value: Capacity | null) => value && value.total > 0 ? 100 * value.used / value.total : null
export const limits = { cpu: [75, 90], memory: [75, 90], disk: [80, 90], swap: [50, 85], http: [2, 3] } as const


export const serviceInterval = 30_000
export type CheckRow = { at: number; ok: number; status: number | null; latency: number }
export type ServiceHistory = {
  from: number; to: number; nextBefore: number | null; checks: CheckRow[]
  summary: { checks: number; successes: number; observedSlots: number; expectedSlots: number; missingSlots: number; availability: number | null }
  buckets: { at: number; checks: number; successes: number; observedSlots: number; avgLatency: number | null }[]
}

export type Plan = { name: string; reserve: number; cpu: number; ramMiB: number; diskGiB: number }
