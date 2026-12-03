export type Capacity = { total: number; available: number; used: number }
export type Disk = Capacity & { mount: string; free: number; fs: string }
export type Interface = { name: string; rx: string; tx: string; down: number | null; up: number | null }
export type Sample = {
  at: number; cpu: number | null; memory: Capacity | null; swap: Capacity | null
  load: number[] | null; uptime: number | null; disks: Disk[]; network: Interface[]
}
export type Point = { at: number; key: string; min: number; max: number; avg: number; count: number }
export type Incident = {
  id: number; key: string; severity: 'warning' | 'critical'; started: number
  updated: number; resolved: number | null; value: number; threshold: number
}
export type Service = {
  id: string; at: number; ok: boolean; status: number | null; latency: number
  failures: number; checks: number; successes: number
}
export type Containers = {
  state: 'disabled' | 'unavailable' | 'ready'; at: number | null
  rows: { name: string; context: string; unit: string; value: number }[]
}
export const percent = (value: Capacity | null) => value && value.total > 0 ? 100 * value.used / value.total : null
export const limits = { cpu: [75, 90], memory: [75, 90], disk: [80, 90], swap: [50, 85], http: [2, 3] } as const
