import type { Sample, Containers } from '../../packages/shared/model.ts'
const gib = 1024 ** 3
function capacity(total: number, used: number) {
  return { total: total * gib, used: used * gib, available: (total - used) * gib }
}
const wave = (at: number, phase = 0) => {
  const t = at / 60_000
  return Math.sin(t * .31 + phase) * .45 + Math.sin(t * .69 + phase) * .20 + Math.sin(t * 1.98) * .24
}
export function demoSample(at: number): Sample {
  const load = 1.04 + wave(at) * .45
  return {
    at, cpu: 34 + wave(at) * 21 + Math.max(0, wave(at, 2) - .25) * 41,
    memory: capacity(12, 7.55 + wave(at, 1) * .45), swap: capacity(2, .18),
    uptime: 1_641_218, load: [load, 1.26, 1.41],
    disks: [{ ...capacity(60, 49.2), mount: '/', fs: 'ext4', free: 11.8 * gib }],
    network: [{ name: 'eth0', rx: '19800000000', tx: '7200000000',
      down: 4_800_000 + wave(at) * 2_500_000, up: 1_100_000 + wave(at, 2) * 700_000 }],
  }
}
export const demoContainers: Containers = { state: 'ready', at: null, rows: [
  { name: 'gateway', context: 'cgroup.cpu', unit: '%', value: 1.2 },
  { name: 'gateway', context: 'cgroup.mem_usage', unit: 'MiB', value: 66 },
  { name: 'app', context: 'cgroup.cpu', unit: '%', value: 4.8 },
  { name: 'app', context: 'cgroup.mem_usage', unit: 'MiB', value: 244 },
] }
