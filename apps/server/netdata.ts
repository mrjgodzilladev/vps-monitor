import type { Containers } from '../../packages/shared/model.ts'
import { fetchTarget, type Target } from './probe.ts'

export async function netdata(target?: Target, read = fetchTarget): Promise<Containers> {
  if (!target) return { state: 'disabled', at: null, rows: [] }
  const at = Date.now()
  try {
    const charts = await read({ ...target, url: new URL('/api/v1/charts', target.url).href }, 4_000_000)
    if (charts.status !== 200) throw new Error()
    const { charts: catalog } = JSON.parse(charts.body)
    if (!catalog || typeof catalog !== 'object' || Array.isArray(catalog)) throw new Error()
    const relevant = Object.entries(catalog).filter(([id, chart]) => {
      const value = chart as { context?: string } | null
      return /^cgroup_[\w.-]+\.(cpu|mem_usage)$/.test(id) && value?.context === 'cgroup' + id.slice(id.lastIndexOf('.'))
    }).slice(0, 12)
    const rows: Containers['rows'] = []
    // Each batch shares the request limit, and only the latest sample is requested.
    for (let index = 0; index < relevant.length; index += 4) {
      await Promise.all(relevant.slice(index, index + 4).map(async ([id, raw]) => {
        const chart = raw as { context: string; units?: string }
        const url = new URL('/api/v1/data', target.url)
        url.search = new URLSearchParams({ chart: id, points: '1', after: '-15', group: 'average' }).toString()
        const result = await read({ ...target, url: url.href }, 64_000)
        if (result.status !== 200) return
        const payload = JSON.parse(result.body)
        const values: unknown = payload.data?.[0]
        if (!Array.isArray(values) || typeof values[0] !== 'number' || values.length < 2) return
        const index = chart.context === 'cgroup.mem_usage' && Array.isArray(payload.labels) ? payload.labels.indexOf('ram') : -1
        const dimensions = chart.context === 'cgroup.cpu' ? values.slice(1) : index > 0 ? [values[index]] : []
        if (!dimensions.length || !dimensions.every(value => typeof value === 'number' && Number.isFinite(value) && value >= 0)) return
        const value = dimensions.reduce((sum, item) => sum + item, 0)
        if (!Number.isFinite(value)) return
        rows.push({
          name: id.slice('cgroup_'.length, id.lastIndexOf('.')).slice(0, 100), context: chart.context,
          unit: typeof chart.units === 'string' ? chart.units.slice(0, 30) : '',
          value,
        })
      }))
    }
    return { state: relevant.length && !rows.length ? 'unavailable' : 'ready', at, rows: rows.sort((a, b) => a.name.localeCompare(b.name) || a.context.localeCompare(b.context)) }
  } catch {
    return { state: 'unavailable', at, rows: [] }
  }
}
