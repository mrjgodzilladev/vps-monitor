import { readFile, statfs } from 'node:fs/promises'
import { join } from 'node:path'
import { performance } from 'node:perf_hooks'
import type { Disk, Sample } from '../../packages/shared/model.ts'

type Counter = { rx: bigint; tx: bigint }

export function parseCpu(input: string) {
  const fields = input.match(/^cpu\s+([^\n]+)/m)?.[1].trim().split(/\s+/).slice(0, 8)
  if (!fields || fields.length !== 8 || fields.some(field => !/^\d+$/.test(field))) return null
  return fields.map(BigInt)
}

function cpuBreakdown(previous: bigint[] | null, current: bigint[] | null) {
  if (!previous || !current) return null
  const delta = current.map((value, i) => value - previous[i])
  const total = delta.reduce((sum, value) => sum + value, 0n)
  if (total <= 0n || delta.some(value => value < 0n)) return null
  return { busy: 100 * Number(total - delta[3] - delta[4]) / Number(total),
    iowait: 100 * Number(delta[4]) / Number(total), steal: 100 * Number(delta[7]) / Number(total) }
}

export const cpuUsage = (...args: Parameters<typeof cpuBreakdown>) => cpuBreakdown(...args)?.busy ?? null

function memoryFields(input: string) {
  return Object.fromEntries(Array.from(input.matchAll(/^(\w+):\s+(\d+) kB$/gm), match => [match[1], Number(match[2]) * 1024]))
}

export function parseMemory(input: string) {
  return memoryCapacity(memoryFields(input))
}

function memoryCapacity(fields: Record<string, number>) {
  function capacity(total: number, available: number) {
    return Number.isSafeInteger(total) && Number.isSafeInteger(available) && available >= 0 && available <= total
      ? { total, available, used: total - available } : null
  }
  const available = fields.MemAvailable ?? fields.MemFree + fields.Buffers + fields.Cached + (fields.SReclaimable ?? 0) - (fields.Shmem ?? 0)
  return { memory: fields.MemTotal > 0 ? capacity(fields.MemTotal, available) : null, swap: capacity(fields.SwapTotal, fields.SwapFree) }
}

export function parseNetwork(input: string) {
  const result = new Map<string, Counter>()
  for (const line of input.split('\n')) {
    const match = line.match(/^\s*([^\s:]+):\s+(.+)$/)
    if (!match) continue
    const values = match[2].trim().split(/\s+/)
    if (values.length === 16 && values.every(value => /^\d+$/.test(value))) {
      result.set(match[1], { rx: BigInt(values[0]), tx: BigInt(values[8]) })
    }
  }
  return result
}

export function networkRate(previous: Counter | undefined, current: Counter, seconds: number) {
  if (!previous || seconds <= 0 || current.rx < previous.rx || current.tx < previous.tx) return { down: null, up: null }
  return { down: Number(current.rx - previous.rx) / seconds, up: Number(current.tx - previous.tx) / seconds }
}

function numbers(input: string, count: number) {
  const values = input.trim().split(/\s+/).slice(0, count)
  return values.length === count && values.every(value => /^\d+(\.\d+)?$/.test(value) && Number.isFinite(Number(value))) ? values.map(Number) : null
}

const filesystems = new Set(['ext2', 'ext3', 'ext4', 'xfs', 'btrfs', 'f2fs', 'zfs', 'bcachefs'])
function unescapeMount(path: string) {
  return path.replace(/\\([0-7]{3})/g, (_, octal: string) => String.fromCharCode(parseInt(octal, 8)))
}
function parseMounts(input: string) {
  return new Map(input.trim().split('\n').map(line => {
    const [left, right] = line.split(' - ')
    const fields = left.split(' ')
    const [fs, source] = right?.split(' ') ?? []
    return [unescapeMount(fields[4] ?? ''), { device: fields[2], fs, identity: fs === 'btrfs' && source ? source : fields[2] }]
  }))
}

export function diskOperations(input: string, selected: Set<string>) {
  const result = new Map<string, Counter>()
  for (const line of input.split('\n')) {
    const fields = line.trim().split(/\s+/)
    const key = fields[0] + ':' + fields[1]
    if (selected.has(key) && fields.length >= 14 && [fields[3], fields[7]].every(field => /^\d+$/.test(field))) {
      result.set(key, { rx: BigInt(fields[3]), tx: BigInt(fields[7]) })
    }
  }
  return result
}

export function collectDisks(input: string, mounts: string[]) {
  return diskCapacity(parseMounts(input), mounts)
}

async function diskCapacity(entries: ReturnType<typeof parseMounts>, mounts: string[]) {
  const seen = new Set<string>()
  const disks: Disk[] = []
  for (const mount of mounts) {
    const entry = entries.get(mount)
    if (!entry?.fs || !filesystems.has(entry.fs) || seen.has(entry.identity)) continue
    const fs = await statfs(mount).catch(() => null)
    if (!fs || fs.blocks <= 0 || fs.bsize <= 0) continue
    const total = fs.blocks * fs.bsize
    const free = fs.bfree * fs.bsize
    const available = fs.bavail * fs.bsize
    if (![total, free, available].every(Number.isSafeInteger) || available < 0 || available > free || free > total) continue
    seen.add(entry.identity)
    disks.push({ mount, fs: entry.fs, total, free, available, used: total - free })
  }
  return disks
}

export function linuxCollector(mounts: string[], interfaces: string[], proc = '/proc') {
  let previousCpu: bigint[] | null = null
  let previousNet = new Map<string, Counter>()
  let previousDisk = new Map<string, Counter>()
  let previousAt = 0
  let previousUptime: number | null = null
  return async (signal?: AbortSignal): Promise<Sample> => {
    const read = (path: string) => readFile(join(proc, path), { encoding: 'utf8', signal }).catch(() => '')

    const [cpuFile, mem, load, uptimeFile, net, mountInfo, pressure, diskStats] = await Promise.all(
      ['stat', 'meminfo', 'loadavg', 'uptime', 'net/dev', 'self/mountinfo', 'pressure/memory', 'diskstats'].map(read))
    signal?.throwIfAborted()
    const now = performance.now()
    const at = Date.now()
    const uptime = numbers(uptimeFile, 1)?.[0] ?? null
    const reset = uptime !== null && previousUptime !== null && uptime < previousUptime
    const cpu = parseCpu(cpuFile)
    const counters = parseNetwork(net)
    const network = interfaces.flatMap(name => {
      const current = counters.get(name)
      if (!current) return []
      return [{ name, rx: String(current.rx), tx: String(current.tx),
        ...networkRate(reset ? undefined : previousNet.get(name), current, (now - previousAt) / 1000) }]
    })
    const utilization = cpuBreakdown(reset ? null : previousCpu, cpu)
    const entries = parseMounts(mountInfo)
    const devices = new Set(mounts.flatMap(mount => {
      const entry = entries.get(mount)
      return entry && filesystems.has(entry.fs) && entry.fs !== 'btrfs' ? [entry.device] : []
    }))
    const io = diskOperations(diskStats, devices)
    const disks = (await diskCapacity(entries, mounts)).map(disk => {
      const device = entries.get(disk.mount)!.device
      const counter = io.get(device)
      if (!counter || disk.fs === 'btrfs') return disk
      const rate = networkRate(reset ? undefined : previousDisk.get(device), counter, (now - previousAt) / 1000)
      return { ...disk, io: { reads: String(counter.rx), writes: String(counter.tx), readsPerSecond: rate.down, writesPerSecond: rate.up } }
    })
    signal?.throwIfAborted()
    previousDisk = io
    previousCpu = cpu
    previousNet = counters
    previousAt = now
    previousUptime = uptime ?? previousUptime
    const fields = memoryFields(mem)
    const memoryCacheBytes = Number.isSafeInteger(fields.Cached) ? fields.Cached : null
    const pressureAvg10 = pressure.match(/^some avg10=(\d+(?:\.\d+)?) /m)
    return { at, memoryCacheBytes, memoryPressureAvg10: pressureAvg10 ? Number(pressureAvg10[1]) : null, cpu: utilization?.busy ?? null, iowait: utilization?.iowait ?? null, steal: utilization?.steal ?? null, ...memoryCapacity(fields), load: numbers(load, 3), uptime,
      disks, network }
  }
}
