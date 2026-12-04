import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import { Activity, ArrowDownLeft, ArrowUpRight, Box, CircleAlert, Clock3, Cpu, HardDrive, LayoutGrid, LogOut, MemoryStick, Network, Radio, Server, Settings, Shield, Terminal } from 'lucide-react'
import { percent, type Containers, type Incident, type Plan, type Point, type Sample, type Service, type ServiceHistory } from '../../packages/shared/model.ts'
import './style.css'

const navigation = [
  ['overview', 'Visão geral', LayoutGrid], ['resources', 'Recursos', Cpu],
  ['storage', 'Armazenamento', HardDrive], ['network', 'Rede', Network],
  ['containers', 'Containers', Box], ['services', 'Serviços', Radio],
  ['incidents', 'Incidentes', CircleAlert], ['capacity', 'Capacidade', HardDrive],
  ['system', 'Sistema', Server], ['reports', 'Relatórios', Activity], ['security', 'Segurança', Shield], ['settings', 'Configurações', Settings],
] as const
type Page = typeof navigation[number][0]
type Theme = 'light' | 'dark' | 'auto'
type Snapshot = {
  sampleAgeMs: number | null
  demo: boolean; csrf: string | null; source: string; sample: Sample | null; stale: boolean
  incidents: Incident[]; containers: Containers; services: (Service | { id: string; at: null })[]
}
type History = { from: number; to: number; step: number; points: Point[]; coverage: { key: string; observedBuckets: number; expectedBuckets: number; avg: number | null; min: number | null; max: number | null }[] }
type SettingsData = { mounts: string[]; interfaces: string[]; services: string[]; netdata: boolean; limits: Record<string, number[]>; retentionDays: number; databaseBudgetMiB: number;
  rules: Record<string, { direction: string; warning: number; critical: number; durationMs: number; hysteresis: number }> }
const ranges = [['1h', '1 h'], ['6h', '6 h'], ['24h', '24 h'], ['7d', '7 dias'], ['30d', '30 dias']]
const numeric = new Intl.NumberFormat('pt-BR', { maximumFractionDigits: 1 })
const precise = new Intl.NumberFormat('pt-BR', { maximumFractionDigits: 2 })
const date = new Intl.DateTimeFormat('pt-BR', { dateStyle: 'short', timeStyle: 'medium' })
const time = new Intl.DateTimeFormat('pt-BR', { timeStyle: 'short' })
const full = (at: number | null | undefined) => at == null ? '—' : date.format(at)
const num = (value: number | null | undefined, suffix = '') => value == null ? '—' : numeric.format(value) + suffix
function bytes(value: number | string | null | undefined, suffix = '') {
  if (value == null) return '—'
  const amount = Number(value)
  const unit = amount >= 1024 ** 3 ? 3 : amount >= 1024 ** 2 ? 2 : amount >= 1024 ? 1 : 0
  return num(amount / 1024 ** unit, ' ' + ['B', 'KiB', 'MiB', 'GiB'][unit] + suffix)
}
function duration(ms: number | null | undefined) {
  if (ms == null) return '—'
  const seconds = Math.max(0, Math.floor(ms / 1000))
  if (seconds >= 86400) return `${Math.floor(seconds / 86400)} d ${Math.floor(seconds / 3600) % 24} h`
  if (seconds >= 3600) return `${Math.floor(seconds / 3600)} h ${Math.floor(seconds / 60) % 60} min`
  return seconds >= 60 ? `${Math.floor(seconds / 60)} min` : `${seconds} s`
}
function metric(key: string) {
  const [kind, ...rest] = key.split(':')
  const name = rest.join(':')
  return ({ cpu: 'CPU', iowait: 'I/O wait', steal: 'Steal', memory: 'Memória RAM', swap: 'Swap', disk: `Disco · ${name}`, http: name,
    down: `Recebido · ${name}`, up: `Enviado · ${name}`, load: `Carga · ${name} min` } as Record<string, string>)[kind] ?? key
}
function readTheme(): Theme {
  const stored = localStorage.getItem('vps-theme')
  return stored === 'light' || stored === 'dark' ? stored : 'auto'
}
function readPage(): Page {
  return navigation.find(([name]) => '#' + name === window.location.hash)?.[0] ?? 'overview'
}
class RequestError extends Error {
  status: number
  constructor(status: number, message: string) { super(message); this.status = status }
}
async function request<T>(path: string, options?: RequestInit): Promise<T> {
  const response = await fetch('/api/' + path, options)
  if (!response.ok) {
    const body = await response.json().catch(() => ({}))
    throw new RequestError(response.status, body.error ?? 'A consulta falhou.')
  }
  return response.status === 204 ? undefined as T : response.json()
}
const cta = (path: Page, label: string) => <a className="action" href={'#' + path}>{label}<ArrowUpRight size={15}/></a>

function Badge({ mood, children }: { mood: 'good' | 'warn' | 'bad' | 'neutral'; children: ReactNode }) {
  return <span className={`badge ${mood}`}><span aria-hidden="true"/>{children}</span>
}
function Panel({ title, icon, extra, children }: { title: string; icon?: ReactNode; extra?: ReactNode; children: ReactNode }) {
  return <section className="panel"><header className="panel-head"><h2>{icon}{title}</h2>{extra}</header>{children}</section>
}
function Table({ columns, children, label }: { columns: string[]; children: ReactNode; label: string }) {
  return <div className="scroll-table" tabIndex={0} role="region" aria-label={label}><table aria-label={label}>
    <thead><tr>{columns.map(column => <th scope="col" key={column}>{column}</th>)}</tr></thead><tbody>{children}</tbody>
  </table></div>
}
function Empty({ children }: { children: ReactNode }) { return <p className="empty">{children}</p> }

function HistoryPanel({ keys, title = 'Histórico de recursos', format = (value: number) => num(value, '%'), ceiling = 100 }: {
  keys?: string; title?: string; format?: (value: number) => string; ceiling?: number | null
}) {
  const [range, setRange] = useState('1h')
  const [data, setData] = useState<History | null>(null)
  const [failed, setFailed] = useState(false)
  const chartFrame = useRef<HTMLDivElement>(null)
  const [width, setWidth] = useState(760)
  const [expanded, setExpanded] = useState(false)
  useEffect(() => {
    const frame = chartFrame.current
    if (!frame) return
    const observer = new ResizeObserver(([entry]) => setWidth(Math.max(230, Math.floor(entry.contentRect.width))))
    observer.observe(frame)
    return () => observer.disconnect()
  }, [])
  useEffect(() => {
    const controller = new AbortController()
    let timer: number
    let failures = 0
    setData(null)
    setFailed(false)
    setExpanded(false)
    async function update() {
      try {
        const query = new URLSearchParams({ range })
        if (keys) query.set('key', keys)
        const history = await request<History>('history?' + query, { signal: controller.signal })
        if (!controller.signal.aborted) { setData(history); setFailed(false); failures = 0 }
      } catch {
        if (!controller.signal.aborted) { setFailed(true); failures++ }
      } finally {
        if (!controller.signal.aborted) timer = window.setTimeout(update, document.hidden ? 180_000 : Math.min(180_000, 60_000 * 2 ** failures))
      }
    }
    void update()
    return () => { controller.abort(); clearTimeout(timer) }
  }, [range, keys])

  const series = [...new Set(data?.points.map(point => point.key))]
  const max = ceiling ?? Math.max(1, ...(data?.points.map(point => point.max) ?? []))
  const left = ceiling === null ? 84 : 53
  const right = width - 12
  const axisTicks = width < 470 ? [0, .5, 1] : [0, .25, .5, .75, 1]
  function plot(key: string) {
    if (!data) return null
    const points = data.points.filter(point => point.key === key)
    return points.map((point, index) => {
      const x = left + (point.at - data.from) / (data.to - data.from) * (right - left)
      const y = 180 - point.avg / max * 162
      return { x, y, move: !index || point.at - points[index - 1].at > data.step }
    })
  }
  const longRange = range === '7d' || range === '30d'
  const axisTime = (at: number) => longRange ? new Intl.DateTimeFormat('pt-BR', { day: '2-digit', month: '2-digit' }).format(at) : time.format(at)
  return <Panel title={title} icon={<Activity size={18}/>} extra={<div className="period" aria-label="Período do histórico">
    {ranges.map(([value, label]) => <button key={value} aria-pressed={range === value} onClick={() => setRange(value)}>{label}</button>)}
  </div>}>
    {failed && <p className="chart-warning" role="status">Falha ao atualizar o histórico.</p>}
    {data?.coverage.map(row => <p className="history-summary" key={row.key}>{metric(row.key)} · {row.observedBuckets}/{row.expectedBuckets} períodos com dados
      {row.avg !== null && row.min !== null && row.max !== null && ` · média ${format(row.avg)} · mín. ${format(row.min)} · máx. ${format(row.max)}`}</p>)}
    <div ref={chartFrame}>
    {!data?.points.length ? <Empty>{data ? 'Nenhuma medição no período selecionado.' : failed ? 'O histórico será consultado novamente.' : 'Carregando medições…'}</Empty> : <>
      <div className="chart-legend">{series.map((key, i) => <span key={key}><i className={i ? 'alt' : ''}/>{metric(key)}</span>)}
        <span className="chart-caption">Média · {Math.round(data.step / 60_000)} min</span></div>
      <svg className="chart" viewBox={`0 0 ${width} 220`} role="img" aria-label={`${title}, ${ranges.find(([value]) => range === value)?.[1]}. Dados disponíveis na tabela abaixo.`}>
        {[1, .75, .5, .25, 0].map(fraction => <g key={fraction}>
          <line x1={left} x2={right} y1={180 - fraction * 162} y2={180 - fraction * 162}/>
          <text x={left - 8} y={184 - fraction * 162} textAnchor="end">{format(max * fraction)}</text>
        </g>)}
        {series.map((key, index) => {
          const points = plot(key) ?? []
          return <g key={key} className={index ? 'series alt' : 'series'}>
            <path d={points.map(point => `${point.move ? 'M' : 'L'}${point.x.toFixed(2)} ${point.y.toFixed(2)}`).join(' ')}/>
            {points.map((point, i) => point.move && (points[i + 1]?.move ?? true) ? <circle key={i} cx={point.x} cy={point.y} r="3"/> : null)}
          </g>
        })}
        {axisTicks.map(fraction => <text key={fraction} x={left + fraction * (right - left)} y="207"
          textAnchor={fraction === 0 ? 'start' : fraction === 1 ? 'end' : 'middle'}>
          {axisTime(data.from + fraction * (data.to - data.from))}
        </text>)}
      </svg>
      <details className="details" onToggle={event => setExpanded(event.currentTarget.open)}><summary>Ver dados do gráfico</summary>
        {expanded && <Table label="Medições do gráfico" columns={['Coleta', 'Métrica', 'Mín.', 'Média', 'Máx.', 'Amostras']}>
          {[...data.points].sort((a, b) => b.at - a.at).map(point => <tr key={point.key + point.at}>
            <td>{full(point.at)}</td><td>{metric(point.key)}</td><td>{format(point.min)}</td><td>{format(point.avg)}</td><td>{format(point.max)}</td><td>{point.count}</td>
          </tr>)}
        </Table>}
      </details>
    </>}
    </div>
  </Panel>
}
function IncidentList({ incidents, compact = false }: { incidents: Incident[]; compact?: boolean }) {
  if (!incidents.length) return <Empty>Nenhum incidente registrado neste período.</Empty>
  if (compact) return <ul className="incident-list">{incidents.slice(0, 4).map(item => <li key={item.id}>
    <span className={`incident-symbol ${item.severity}`}><CircleAlert size={17}/></span>
    <div><strong>{metric(item.key)}</strong><small>{item.reason === 'latency' ? 'Latência sustentada ≥ 1 s' : item.key.startsWith('http:') ? `${item.value} falhas consecutivas` : `${num(item.value, '%')} · limite ${num(item.threshold, '%')}`}</small></div>
    <Badge mood={item.severity === 'critical' ? 'bad' : 'warn'}>{item.severity === 'critical' ? 'Crítico' : 'Atenção'}</Badge>
  </li>)}</ul>
  return <Table label="Incidentes registrados" columns={['Origem', 'Severidade', 'Início observado', 'Atualização', 'Resolução', 'Duração', 'Valor / limite']}>
    {incidents.map(item => <tr key={item.id}><td><strong>{metric(item.key)}</strong></td>
      <td><Badge mood={item.severity === 'critical' ? 'bad' : 'warn'}>{item.severity === 'critical' ? 'Crítico' : 'Atenção'}</Badge></td>
      <td>{full(item.started)}</td><td>{full(item.updated)}</td><td>{item.resolved ? full(item.resolved) : item.acknowledged ? 'Em aberto · reconhecido' : 'Em aberto'}</td>
      <td>{item.silencedUntil && item.silencedUntil > Date.now() && <small>Silenciado até {full(item.silencedUntil)}<br/></small>}{duration((item.resolved ?? Date.now()) - item.started)}</td><td>{item.reason === 'latency' ? 'Latência ≥ 1 s' : `${num(item.value, item.key.startsWith('http:') ? '' : '%')} / ${num(item.threshold)}`}</td>
    </tr>)}
  </Table>
}
function CheckHistory({ id }: { id: string }) {
  const [data, setData] = useState<ServiceHistory | null>(null)
  const [cursor, setCursor] = useState<{ to: number; before: number } | null>(null)
  const [error, setError] = useState(false)
  const [loading, setLoading] = useState(true)
  const [expanded, setExpanded] = useState(false)
  useEffect(() => {
    const controller = new AbortController()
    const query = cursor ? `?to=${cursor.to}&before=${cursor.before}` : ''
    request<ServiceHistory>('services/' + encodeURIComponent(id) + query, { signal: controller.signal })
      .then(result => { if (!controller.signal.aborted) setData(result) })
      .catch(() => { if (!controller.signal.aborted) setError(true) })
      .finally(() => { if (!controller.signal.aborted) setLoading(false) })
    return () => controller.abort()
  }, [id, cursor])
  function page(next: typeof cursor) {
    setError(false)
    setLoading(true)
    setCursor(next && { ...next })
  }
  return <>
    {loading && <p role="status">Carregando verificações…</p>}
    {error && <p role="alert">Falha ao consultar verificações.</p>}
    {data && <>
      <p className="studio-copy">{full(data.from)} — {full(data.to)}</p>
      <p className="studio-copy">Disponibilidade observada: {num(data.summary.availability === null ? null : data.summary.availability * 100, '%')}
        {' · '}{data.summary.successes} de {data.summary.checks} verificações bem-sucedidas
        {' · '}{data.summary.missingSlots} de {data.summary.expectedSlots} intervalos sem amostra</p>
      <details className="details" onToggle={event => setExpanded(event.currentTarget.open)}><summary>Agregações de 15 minutos</summary>
        {expanded &&
        <Table label="Cobertura e latência por período" columns={['Início', 'Verificações', 'Sucessos', 'Intervalos sem amostra', 'Latência média']}>
          {data.buckets.map(row => <tr key={row.at}><td>{full(row.at)}</td><td>{row.checks}</td><td>{row.successes}</td>
            <td>{30 - row.observedSlots}</td><td>{num(row.avgLatency, ' ms')}</td></tr>)}
        </Table>}
      </details>
      <h4>Amostras detalhadas</h4>
      {data.checks.length ? <Table label={`Verificações de ${id}`} columns={['Horário', 'Resultado', 'HTTP', 'Latência']}>
        {data.checks.map(row => <tr key={row.at}><td>{full(row.at)}</td><td>{row.ok ? 'Disponível' : 'Falha'}</td><td>{row.status ?? '—'}</td><td>{num(row.latency, ' ms')}</td></tr>)}
      </Table> : <Empty>Nenhuma verificação nesta página.</Empty>}
      <div className="history-pages">
        {cursor && <button disabled={loading} onClick={() => page(null)}>Voltar às mais recentes</button>}
        {data.nextBefore !== null && <button disabled={loading} onClick={() => page({ to: data.to, before: data.nextBefore! })}>Verificações anteriores</button>}
      </div>
    </>}
  </>
}
function Services({ rows, compact = false }: { rows: Snapshot['services']; compact?: boolean }) {
  const [selected, setSelected] = useState<string | null>(null)
  if (!rows.length) return <Empty>Nenhum endpoint autorizado. Cadastre serviços no arquivo de configuração local.</Empty>
  return <>
    <Table label="Serviços monitorados" columns={compact ? ['Serviço', 'Estado', 'Latência'] : ['Serviço', 'Estado', 'HTTP', 'Latência', 'Última verificação', 'Falhas', 'Verificações bem-sucedidas · 24 h', 'Validade TLS']}>
      {rows.map(service => {
        const stale = service.at !== null && Date.now() - service.at > 60_000
        const slow = service.at !== null && service.ok && service.latency >= 1000
        return <tr key={service.id}><td>{compact ? <strong>{service.id}</strong> : <button className="text-button" aria-expanded={selected === service.id} onClick={() => setSelected(selected === service.id ? null : service.id)}>{service.id}</button>}</td>
          <td><Badge mood={service.at === null || stale ? 'neutral' : service.ok ? slow ? 'warn' : 'good' : 'bad'}>
            {service.at === null || stale ? 'Desconhecido' : slow ? 'Degradado' : service.ok ? 'Operacional' : 'Indisponível'}
          </Badge></td>
          {!compact && <td>{service.at === null ? '—' : service.status ?? '—'}</td>}
          <td>{service.at === null ? '—' : num(service.latency, ' ms')}</td>
          {!compact && <><td>{full(service.at)}</td><td>{service.at === null ? '—' : service.failures}</td><td>{service.at === null || !service.checks ? '—' : num(service.successes * 100 / service.checks, '%')}</td><td>{service.at === null ? '—' : full(service.tlsExpiry)}</td></>}
        </tr>
      })}
    </Table>
    {selected && <section className="checks"><h3>Verificações · {selected}</h3><CheckHistory key={selected} id={selected}/></section>}
  </>
}

function Tiles({ state }: { state: Snapshot }) {
  const sample = state.sample
  const disk = sample?.disks[0]
  const active = new Map(state.incidents.filter(item => item.resolved === null).map(item => [item.key, item.severity]))
  const cards = [
    { key: 'cpu', label: 'CPU', icon: Cpu, value: sample?.cpu, sub: 'Utilização por deltas de CPU' },
    { key: 'memory', label: 'Memória RAM', icon: MemoryStick, value: percent(sample?.memory ?? null), sub: sample?.memory ? `${bytes(sample.memory.used)} de ${bytes(sample.memory.total)}` : 'MemAvailable · /proc' },
    { key: disk ? 'disk:' + disk.mount : 'disk', label: 'Armazenamento', icon: HardDrive, value: percent(disk ?? null), sub: disk ? `${disk.mount} · ${bytes(disk.available)} disponíveis` : 'Montagens autorizadas' },
    { key: 'swap', label: 'Swap', icon: Server, value: percent(sample?.swap ?? null), sub: sample?.swap?.total === 0 ? 'Sem swap configurada' : sample?.swap ? `${bytes(sample.swap.used)} de ${bytes(sample.swap.total)}` : 'Capacidade de troca' },
  ]
  return <div className="tiles">{cards.map(({ key, icon: Icon, label, value, sub }) => <section key={key} className={'tile ' + (active.get(key) ?? '')}>
    <h2><Icon size={17}/>{label}</h2><p className="tile-value">{num(value)}{value != null && <span>%</span>}</p>
    <p className="tile-sub">{sub}</p><meter aria-label={label} min={0} max={100} value={value ?? 0} hidden={value == null}/>
  </section>)}</div>
}
function Overview({ state }: { state: Snapshot }) {
  const active = state.incidents.filter(item => item.resolved === null)
  return <>
    <Tiles state={state}/>
    <div className="work-grid">
      <HistoryPanel/>
      <Panel title="Em atenção" icon={<CircleAlert size={18}/>} extra={<span className="count">{active.length}</span>}>
        <IncidentList incidents={active} compact/>{cta('incidents', 'Ver incidentes')}
      </Panel>
    </div>
    <div className="work-grid lower">
      <Panel title="Serviços HTTP" icon={<Radio size={18}/>} extra={cta('services', 'Ver serviços')}><Services rows={state.services} compact/></Panel>
      <Panel title="Sistema" icon={<Server size={18}/>}>
        <dl className="facts"><div><dt>Tempo ligado</dt><dd>{duration(state.sample?.uptime == null ? null : state.sample.uptime * 1000)}</dd></div>
          <div><dt>Carga · 1 / 5 / 15 min</dt><dd>{state.sample?.load?.map(value => precise.format(value)).join(' / ') ?? '—'}</dd></div>
          <div><dt>Origem</dt><dd>{state.source}</dd></div></dl>
      </Panel>
    </div>
  </>
}
function Resources({ state }: { state: Snapshot }) {
  const [selected, setSelected] = useState('cpu')
  return <><Tiles state={state}/>
    <Panel title="Memória, swap e carga"><dl className="facts split">
      <div><dt>RAM total</dt><dd>{bytes(state.sample?.memory?.total)}</dd></div>
      <div><dt>RAM disponível</dt><dd>{bytes(state.sample?.memory?.available)}</dd></div>
      <div><dt>Swap disponível</dt><dd>{bytes(state.sample?.swap?.available)}</dd></div>
      <div><dt>Carga · 1 / 5 / 15 min</dt><dd>{state.sample?.load?.map(value => precise.format(value)).join(' / ') ?? '—'}</dd></div>
    </dl></Panel>
    <div className="controls"><label>Métrica <select value={selected} onChange={event => setSelected(event.target.value)}>
      {['cpu', 'iowait', 'steal', 'memory', 'swap', 'load:1', 'load:5', 'load:15'].map(key => <option key={key} value={key}>{metric(key)}</option>)}
    </select></label></div>
    <HistoryPanel keys={selected} title={metric(selected)} ceiling={selected.startsWith('load:') ? null : 100} format={selected.startsWith('load:') ? num : undefined}/>
  </>
}
function Storage({ state }: { state: Snapshot }) {
  const [choice, setChoice] = useState('')
  const disks = state.sample?.disks ?? []
  const current = disks.find(item => item.mount === choice) ?? disks[0]
  return <><Panel title="Sistemas de arquivos" icon={<HardDrive size={18}/>}>
    {!disks.length ? <Empty>Nenhuma montagem autorizada retornou medições.</Empty> : <Table label="Capacidade dos sistemas de arquivos" columns={['Montagem', 'Sistema', 'Total', 'Usado', 'Livre', 'Disponível', 'Uso']}>
      {disks.map(disk => <tr key={disk.mount}><td><button className="text-button" aria-pressed={current.mount === disk.mount} onClick={() => setChoice(disk.mount)}>{disk.mount}</button></td>
        <td>{disk.fs}</td><td>{bytes(disk.total)}</td><td>{bytes(disk.used)}</td><td>{bytes(disk.free)}</td><td>{bytes(disk.available)}</td><td>{num(percent(disk), '%')}</td></tr>)}
    </Table>}
    {current && <dl className="facts split">
      <div><dt>Leituras do dispositivo</dt><dd>{current.io?.reads ?? '—'} · {num(current.io?.readsPerSecond, ' op/s')}</dd></div>
      <div><dt>Gravações do dispositivo</dt><dd>{current.io?.writes ?? '—'} · {num(current.io?.writesPerSecond, ' op/s')}</dd></div>
    </dl>}
  </Panel>{current && <HistoryPanel keys={'disk:' + current.mount} title={'Ocupação · ' + current.mount}/>}</>
}
function Traffic({ state }: { state: Snapshot }) {
  const [choice, setChoice] = useState('')
  const [direction, setDirection] = useState('down')
  const rows = state.sample?.network ?? []
  const current = rows.find(item => item.name === choice) ?? rows[0]
  return <><Panel title="Interfaces autorizadas" icon={<Network size={18}/>}>
    {!rows.length ? <Empty>Nenhuma interface autorizada retornou medições.</Empty> : <Table label="Tráfego por interface" columns={['Interface', 'Recepção', 'Envio', 'Bytes recebidos', 'Bytes enviados']}>
      {rows.map(item => <tr key={item.name}><td><button className="text-button" aria-pressed={current.name === item.name} onClick={() => setChoice(item.name)}>{item.name}</button></td>
        <td>{bytes(item.down, '/s')}</td><td>{bytes(item.up, '/s')}</td><td>{BigInt(item.rx).toLocaleString('pt-BR')}</td><td>{BigInt(item.tx).toLocaleString('pt-BR')}</td></tr>)}
    </Table>}
  </Panel>{current && <><div className="controls">
    <button type="button" aria-pressed={direction === 'down'} onClick={() => setDirection('down')}><ArrowDownLeft size={16}/> Recepção</button>
    <button type="button" aria-pressed={direction === 'up'} onClick={() => setDirection('up')}><ArrowUpRight size={16}/> Envio</button>
  </div><HistoryPanel keys={direction + ':' + current.name} title={metric(direction + ':' + current.name)} ceiling={null} format={value => bytes(value, '/s')}/></>}</>
}
function ContainerPage({ data }: { data: Containers }) {
  return <Panel title="Cgroups · Netdata" icon={<Box size={18}/>} extra={<small>{full(data.at)}</small>}>
    {data.state !== 'ready' || !data.rows.length ? <Empty>{data.state === 'disabled' ? 'Integração opcional desativada.' : data.state === 'unavailable' ? 'A integração não retornou medições válidas.' : 'Nenhum contexto de container suportado foi encontrado.'}</Empty> :
      <Table label="Métricas de containers" columns={['Grupo', 'Contexto', 'Valor']}>
        {data.rows.map(row => <tr key={row.name + row.context}><td>{row.name}</td><td>{row.context}</td><td>{num(row.value)} {row.unit}</td></tr>)}
      </Table>}
  </Panel>
}
function Preferences({ theme, choose }: { theme: Theme; choose: (theme: Theme) => void }) {
  const [data, setData] = useState<SettingsData | null>(null)
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    const controller = new AbortController()
    request<SettingsData>('settings', { signal: controller.signal }).then(setData).catch(() => { if (!controller.signal.aborted) setFailed(true) })
    return () => controller.abort()
  }, [])
  return <>
    <Panel title="Aparência"><div className="settings-body"><label>Tema <select value={theme} onChange={event => choose(event.target.value as Theme)}>
      <option value="auto">Automático</option><option value="light">Claro</option><option value="dark">Escuro</option>
    </select></label></div></Panel>
    <Panel title="Política de coleta">{!data ? <Empty>{failed ? 'Falha ao consultar a configuração.' : 'Carregando configuração…'}</Empty> : <>
      <dl className="facts split">
        <div><dt>Coleta Linux</dt><dd>A cada 5 s</dd></div><div><dt>Verificações HTTP</dt><dd>A cada 30 s</dd></div>
        <div><dt>Montagens</dt><dd>{data.mounts.join(', ') || 'Nenhuma'}</dd></div><div><dt>Interfaces</dt><dd>{data.interfaces.join(', ') || 'Nenhuma'}</dd></div>
        <div><dt>Serviços</dt><dd>{data.services.join(', ') || 'Nenhum'}</dd></div><div><dt>Retenção / teto do banco</dt><dd>{data.retentionDays} dias / {data.databaseBudgetMiB} MiB</dd></div><div><dt>Netdata</dt><dd>{data.netdata ? 'Configurado' : 'Desativado'}</dd></div>
      </dl><p className="settings-note">Altere a coleta e os destinos no arquivo local do operador e reinicie o serviço.</p>
    </>}</Panel>
    {data && <Panel title="Limites de alerta"><Table label="Limites de alerta" columns={['Métrica', 'Atenção', 'Crítico']}>
      {Object.entries(data.limits).map(([key, [warn, critical]]) => {
        const rule = data.rules[key]
        const suffix = key === 'http' ? ' falhas' : '%'
        const operator = rule ? rule.direction === 'lower' ? '≤ ' : '≥ ' : ''
        return <tr key={key}><td>{key === 'http' ? 'Serviços HTTP' : key === 'disk' ? 'Armazenamento' : metric(key)}</td>
          <td>{operator}{rule?.warning ?? warn}{suffix}</td><td>{operator}{rule?.critical ?? critical}{suffix}</td></tr>
      })}
    </Table></Panel>}
  </>
}
function write<T>(path: string, csrf: string | null, body: object) {
  return request<T>(path, { method: 'POST', headers: {
    'Content-Type': 'application/json', ...(csrf ? { 'X-CSRF-Token': csrf } : {}),
  }, body: JSON.stringify(body) })
}

type Projection = { plan: Plan; sampledAt: number | null; mount: string | null; remaining: {
  ramRemainingMiB: number | null; diskRemainingGiB: number | null; cpuRemainingPoints: number | null
}; observed: { cpuPercent: number | null; memoryTotal: number | null; diskTotal: number | null }; limiters: string[] }
function CapacityPlanner({ csrf }: { csrf: string | null }) {
  const [rows, setRows] = useState<Projection[]>([])
  const [message, setMessage] = useState('')
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    const controller = new AbortController()
    request<Projection[]>('plans', { signal: controller.signal }).then(setRows)
      .catch(() => { if (!controller.signal.aborted) setMessage('Falha ao consultar cenários.') })
    return () => controller.abort()
  }, [])
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const fields = new FormData(event.currentTarget)
    setBusy(true)
    try {
      const result = await write<Projection>('plans', csrf, {
        name: String(fields.get('name')), reserve: Number(fields.get('reserve')), cpu: Number(fields.get('cpu')),
        ramMiB: Number(fields.get('ram')), diskGiB: Number(fields.get('disk')),
      })
      setRows(previous => [...previous.filter(item => item.plan.name !== result.plan.name), result])
      setMessage('Cenário salvo.')
    } catch (error) { setMessage(error instanceof Error ? error.message : 'Falha ao salvar cenário.') }
    finally { setBusy(false) }
  }
  return <>
    <Panel title="Simular novo projeto"><form className="studio-form" onSubmit={submit}>
      <label>Nome do cenário<input name="name" required maxLength={48} pattern={String.raw`[a-zA-Z0-9][a-zA-Z0-9 _.\-]{0,47}`}/></label>
      <label>Reserva operacional (%)<input name="reserve" type="number" min="0" max="90" step="any" defaultValue="20" required/></label>
      <label>CPU adicional (p.p.)<input name="cpu" type="number" min="0" max="100" step="any" defaultValue="5" required/></label>
      <label>RAM adicional (MiB)<input name="ram" type="number" min="0" max="1048576" step="any" defaultValue="256" required/></label>
      <label>Disco adicional (GiB)<input name="disk" type="number" min="0" max="1048576" step="any" defaultValue="2" required/></label>
      <button className="primary" disabled={busy}>Simular e salvar</button>
    </form><p role="status">{message}</p></Panel>
    <Panel title="Comparar cenários">
      <p className="studio-copy">As folgas estimadas descontam a reserva e o consumo informado da amostra observada. CPU em pontos percentuais é uma aproximação.</p>
      {!rows.length ? <Empty>Nenhum cenário salvo.</Empty> : <Table label="Comparação" columns={['Cenário', 'Amostra observada', 'CPU restante / uso observado', 'RAM restante / total', 'Disco restante / total', 'Potenciais limitadores']}>
        {rows.map(row => <tr key={row.plan.name}><td>{row.plan.name}</td><td>{full(row.sampledAt)}</td>
          <td>{num(row.remaining.cpuRemainingPoints, ' p.p.')} / {num(row.observed.cpuPercent, '%')}</td><td>{num(row.remaining.ramRemainingMiB, ' MiB')} / {bytes(row.observed.memoryTotal)}</td>
          <td>{num(row.remaining.diskRemainingGiB, ' GiB')}{row.mount && ` · ${row.mount}`}</td><td>{row.limiters.join(', ') || '—'}</td></tr>)}
      </Table>}
    </Panel>
    <HistoryPanel/>
  </>
}

function IncidentActions({ incidents, csrf }: { incidents: Incident[]; csrf: string | null }) {
  const [active, select] = useState('')
  const [notes, setNotes] = useState<{ id: number; at: number; text: string }[]>([])
  const [message, setMessage] = useState('')
  const item = incidents.find(incident => String(incident.id) === active)
  useEffect(() => {
    setNotes([])
    if (!active) return
    const controller = new AbortController()
    request<{ notes: typeof notes }>('incidents/' + active, { signal: controller.signal }).then(data => setNotes(data.notes))
      .catch(() => { if (!controller.signal.aborted) setMessage('Falha ao carregar anotações.') })
    return () => controller.abort()
  }, [active])
  async function act(body: object) {
    try {
      await write('incidents/' + active, csrf, body)
      const result = await request<{ notes: typeof notes }>('incidents/' + active)
      setNotes(result.notes)
      setMessage('Alteração registrada.')
    } catch (error) { setMessage(error instanceof Error ? error.message : 'Falha ao registrar alteração.') }
  }
  if (!incidents.length) return null
  return <Panel title="Ações e anotações">
    <label>Incidente <select value={active} onChange={event => { select(event.target.value); setMessage('') }}>
      <option value="">Selecione um incidente</option>
      {incidents.map(incident => <option key={incident.id} value={incident.id}>{metric(incident.key)} · {full(incident.started)}</option>)}
    </select></label>
    {item && <>
      {item.resolved === null && <div className="history-pages">
        <button onClick={() => void act({ action: 'ack' })}>Reconhecer alerta</button>
        <button onClick={() => void act({ action: 'silence', minutes: 60 })}>Silenciar por 1 h</button>
        <button onClick={() => void act({ action: 'silence', minutes: 0 })}>Remover silêncio</button>
      </div>}
      <form className="studio-form" onSubmit={event => {
        event.preventDefault()
        const form = event.currentTarget
        void act({ action: 'note', text: new FormData(form).get('note') })
      }}><label>Anotação<input name="note" required maxLength={400}/></label><button>Registrar anotação</button></form>
      <ul>{notes.map(note => <li key={note.id}>{full(note.at)} · {note.text}</li>)}</ul>
    </>}
    <p role="status">{message}</p>
  </Panel>
}

function SystemPanel() {
  const [data, setData] = useState<{ scope: string; system: { os: string; kernel: string; architecture: string; logicalCpuAvailable: number; processMemoryLimit: number | null } | null;
    collector: { serviceConcurrency: number; serviceTimeoutMs: number }; sample: { uptime: number | null; memory: Sample['memory']; swap: Sample['swap']; memoryCacheBytes: number | null; memoryPressureAvg10: number | null; iowait: number | null; steal: number | null } | null } | null>(null)
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    const controller = new AbortController()
    request<NonNullable<typeof data>>('system', { signal: controller.signal }).then(setData)
      .catch(() => { if (!controller.signal.aborted) setFailed(true) })
    return () => controller.abort()
  }, [])
  return <Panel title="Inventário observável">{data ? <>
    <p className="studio-copy">{data.scope === 'fixture' ? 'Ambiente fictício' : 'Escopo visível ao processo Linux. Em containers, a capacidade atribuída pode ser menor.'}</p>
    <dl className="facts split">
      <div><dt>Sistema / kernel</dt><dd>{data.system ? data.system.os + ' ' + data.system.kernel : '—'}</dd></div>
      <div><dt>Arquitetura</dt><dd>{data.system?.architecture ?? '—'}</dd></div>
      <div><dt>Paralelismo disponível ao processo</dt><dd>{data.system?.logicalCpuAvailable ?? '—'}</dd></div>
      <div><dt>Uptime observado</dt><dd>{duration(data.sample?.uptime == null ? null : data.sample.uptime * 1000)}</dd></div>
      <div><dt>Memória total / disponível</dt><dd>{bytes(data.sample?.memory?.total)} / {bytes(data.sample?.memory?.available)}</dd></div>
      <div><dt>Cache de páginas (Cached)</dt><dd>{bytes(data.sample?.memoryCacheBytes)}</dd></div>
      <div><dt>Pressão de memória (PSI some, 10 s)</dt><dd>{num(data.sample?.memoryPressureAvg10, '%')}</dd></div>
      <div><dt>Limite de memória do processo</dt><dd>{bytes(data.system?.processMemoryLimit)}</dd></div>
      <div><dt>Swap total</dt><dd>{bytes(data.sample?.swap?.total)}</dd></div>
      <div><dt>I/O wait / steal</dt><dd>{num(data.sample?.iowait, '%')} / {num(data.sample?.steal, '%')}</dd></div>
      <div><dt>Sondas simultâneas / timeout</dt><dd>{data.collector.serviceConcurrency} / {num(data.collector.serviceTimeoutMs / 1000, ' s')}</dd></div>
    </dl>
  </> : <Empty>{failed ? 'Falha ao consultar o inventário.' : 'Carregando inventário…'}</Empty>}</Panel>
}

function SecurityPanel() {
  const [data, setData] = useState<{ demo: boolean; bind: string; transport: string; targets: { id: string; policy: string }[] } | null>(null)
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    const controller = new AbortController()
    request<NonNullable<typeof data>>('security', { signal: controller.signal }).then(setData)
      .catch(() => { if (!controller.signal.aborted) setFailed(true) })
    return () => controller.abort()
  }, [])
  return <Panel title="Política de acesso e destinos">{data ? <>
    <dl className="facts split">
      <div><dt>Escuta padrão</dt><dd>{data.bind}</dd></div>
      <div><dt>Transporte configurado</dt><dd>{data.transport === 'https-proxy' ? 'HTTPS via proxy' : 'HTTP local'}</dd></div>
      <div><dt>Controle de acesso</dt><dd>{data.demo ? 'Demonstração local' : 'Sessão administrativa e CSRF'}</dd></div>
      <div><dt>Redirecionamentos nas sondas</dt><dd>Bloqueados</dd></div>
    </dl>
    {data.targets.length > 0 && <Table label="Políticas dos destinos" columns={['Serviço', 'Destino permitido']}>
      {data.targets.map(target => <tr key={target.id}><td>{target.id}</td><td>{target.policy === 'public' ? 'Endereço público' : 'IP explícito'}</td></tr>)}
    </Table>}
  </> : <Empty>{failed ? 'Falha ao consultar a política.' : 'Carregando política…'}</Empty>}</Panel>
}

function Reports() {
  return <Panel title="Exportar últimas 24 horas">
    <p className="studio-copy">CPU, memória, disponibilidade observada, cobertura HTTP e incidentes.</p>
    <div className="history-pages">{['md', 'csv', 'json'].map(format =>
      <a className="action" key={format} href={'/api/report?format=' + format}>{format === 'md' ? 'Markdown' : format.toUpperCase()}</a>)}</div>
  </Panel>
}

function Brand() {
  return <div className="brand"><span><Terminal size={23}/></span><div><strong>VPS Monitor</strong><small>Infrastructure Intelligence Studio</small></div></div>
}
function Login({ login, error }: { login: (name: string, password: string) => Promise<void>; error: string }) {
  const [busy, setBusy] = useState(false)
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const data = new FormData(event.currentTarget)
    setBusy(true)
    try { await login(String(data.get('name')), String(data.get('password'))) } finally { setBusy(false) }
  }
  return <main className="login"><div className="login-inner"><Brand/><h1>Acesso administrativo</h1>
    <form onSubmit={submit}>
      <label>Usuário<input name="name" required maxLength={64} autoComplete="username"/></label>
      <label>Senha<input name="password" type="password" required maxLength={256} autoComplete="current-password"/></label>
      {error && <p className="error" role="alert">{error}</p>}
      <button disabled={busy} className="primary">{busy ? 'Entrando…' : 'Entrar'}</button>
    </form>
  </div></main>
}
function App() {
  const [page, setPage] = useState(readPage)
  const [theme, setTheme] = useState(readTheme)
  const [state, setState] = useState<Snapshot | null>(null)
  const [access, setAccess] = useState<'loading' | 'login' | 'ready'>('loading')
  const [error, setError] = useState('')
  const activity = useRef({ last: 0, sent: 0 })
  useEffect(() => {
    document.documentElement.dataset.theme = theme
    localStorage.setItem('vps-theme', theme)
  }, [theme])
  useEffect(() => {
    const change = () => {
      setPage(readPage())
      document.getElementById('main')?.focus()
    }
    const interact = () => { activity.current.last = Date.now() }
    window.addEventListener('hashchange', change)
    window.addEventListener('keydown', interact)
    window.addEventListener('pointerdown', interact)
    return () => {
      window.removeEventListener('hashchange', change)
      window.removeEventListener('keydown', interact)
      window.removeEventListener('pointerdown', interact)
    }
  }, [])
  useEffect(() => {
    if (access === 'login') return
    let timer: number
    let failures = 0
    let running = false
    const controller = new AbortController()
    async function poll() {
      if (running || controller.signal.aborted) return
      running = true
      try {
        const { last, sent } = activity.current
        const recent = !document.hidden && last > sent
        const next = await request<Snapshot>('state', {
          signal: controller.signal, headers: recent ? { 'X-User-Active': '1' } : {},
        })
        if (controller.signal.aborted) return
        if (recent) activity.current.sent = last
        failures = 0
        setState(next)
        setError('')
        if (access === 'loading') setAccess('ready')
      } catch (cause) {
        if (controller.signal.aborted) return
        if (cause instanceof RequestError && cause.status === 401) {
          setState(null)
          setAccess('login')
          return
        }
        failures++
        setError('Conexão indisponível. Tentando novamente.')
      } finally {
        running = false
      }
      if (!controller.signal.aborted) timer = window.setTimeout(poll, Math.max(document.hidden ? 30_000 : 5000, Math.min(60_000, 5000 * 2 ** failures)))
    }
    const visible = () => { if (!document.hidden) { clearTimeout(timer); void poll() } }
    document.addEventListener('visibilitychange', visible)
    void poll()
    return () => { controller.abort(); clearTimeout(timer); document.removeEventListener('visibilitychange', visible) }
  }, [access])
  async function login(name: string, password: string) {
    setError('')
    try {
      await request('login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name, password }) })
      setAccess('loading')
    } catch (cause) {
      setError(cause instanceof RequestError ? cause.message : 'Não foi possível conectar.')
    }
  }
  async function logout() {
    try {
      await request('logout', { method: 'POST', headers: { 'X-CSRF-Token': state?.csrf ?? '' } })
      setState(null)
      setAccess('login')
    } catch (cause) {
      if (cause instanceof RequestError && cause.status === 401) { setState(null); setAccess('login') }
      else setError('Falha ao encerrar a sessão.')
    }
  }
  if (access === 'login') return <Login login={login} error={error}/>
  if (!state) return <main className="login"><div className="login-inner"><Brand/><p role="status">{error || 'Conectando ao monitor…'}</p></div></main>
  const title = navigation.find(([name]) => name === page)?.[1]
  const waiting = !state.sample && !error
  const stale = !waiting && (state.stale || Boolean(error))
  const healthy = state.sample?.cpu != null && state.sample.memory != null && state.sample.load != null
  return <div className="desk">
    <a className="skip" href="#main" onClick={event => { event.preventDefault(); document.getElementById('main')?.focus() }}>Pular para o conteúdo</a>
    <aside className="sidebar"><Brand/>
      <nav aria-label="Monitoramento">{navigation.map(([key, label, Icon]) => <a href={'#' + key} aria-current={key === page ? 'page' : undefined} key={key}>
        <Icon size={17}/><span>{label}</span>
      </a>)}</nav>
      <div className="side-footer"><span><Server size={15}/> {state.demo ? 'Ambiente fictício' : 'Linux · escopo local'}</span>
        {state.demo ? <small>V2</small> : <button onClick={() => void logout()}><LogOut size={15}/> Sair</button>}</div>
    </aside>
    <div className="workspace">
      <header className="topbar"><span><Terminal size={16}/> <strong>Monitoramento</strong> <span className="slash">/</span> {title}</span>
        {state.demo && <span className="demo"><span/>Demonstração</span>}
      </header>
      <main id="main" tabIndex={-1}>
        <header className="page-head"><div><h1>{title}</h1><p><Clock3 size={14}/> Última coleta <time dateTime={state.sample ? new Date(state.sample.at).toISOString() : undefined}>{full(state.sample?.at)}</time>{state.sampleAgeMs !== null && <span>· há {duration(state.sampleAgeMs)}</span>}</p></div>
          <Badge mood={stale ? 'warn' : healthy ? 'good' : 'neutral'}>{waiting ? 'Aguardando coleta' : stale ? 'Coleta desatualizada' : healthy ? 'Coleta ativa' : 'Coleta parcial'}</Badge></header>
        {error && <p className="error" role="status">{error}</p>}
        {page === 'overview' && <Overview state={state}/>}
        {page === 'resources' && <Resources state={state}/>}
        {page === 'storage' && <Storage state={state}/>}
        {page === 'network' && <Traffic state={state}/>}
        {page === 'containers' && <ContainerPage data={state.containers}/>}
        {page === 'services' && <Panel title="Endpoints autorizados" icon={<Radio size={18}/>}><Services rows={state.services}/></Panel>}
        {page === 'incidents' && <><Panel title="Incidentes ativos e resolvidos" icon={<CircleAlert size={18}/>}><IncidentList incidents={state.incidents}/></Panel>
          <IncidentActions incidents={state.incidents} csrf={state.csrf}/></>}
        {page === 'capacity' && <CapacityPlanner csrf={state.csrf}/>}
        {page === 'system' && <SystemPanel/>}
        {page === 'reports' && <Reports/>}
        {page === 'security' && <SecurityPanel/>}
        {page === 'settings' && <Preferences theme={theme} choose={setTheme}/>}
      </main>
    </div>
  </div>
}
createRoot(document.getElementById('root')!).render(<App/>)
