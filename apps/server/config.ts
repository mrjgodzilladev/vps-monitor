import { readFileSync } from 'node:fs'
import { isAbsolute, resolve } from 'node:path'
import { targetUrl, type Target } from './probe.ts'

export type MetricRule = { direction: 'upper' | 'lower'; warning: number; critical: number; durationMs: number; hysteresis: number }
export type Config = {
  port: number; origin: string; db: string; mounts: string[]
  interfaces: string[]; services: Target[]; netdata?: Target; demo: boolean; retentionDays?: number; rules?: Record<string, MetricRule>
}
const isObject = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value)
function strings(value: unknown, valid: (value: string) => boolean) {
  if (!Array.isArray(value) || value.length > 8 || !value.every(item => typeof item === 'string' && valid(item))) throw new Error('Lista de coleta inválida.')
  if (new Set(value).size !== value.length) throw new Error('Lista com duplicatas.')
  return value as string[]
}
function endpoint(value: unknown): Target {
  if (!isObject(value) || typeof value.id !== 'string' || !/^[\w.-]{1,48}$/.test(value.id) ||
      typeof value.url !== 'string' || value.url.length > 2048 ||
      (value.privateIp !== undefined && typeof value.privateIp !== 'string') ||
      (value.port !== undefined && (!Number.isInteger(value.port) || Number(value.port) < 1 || Number(value.port) > 65535)) ||
      Object.keys(value).some(key => !['id', 'url', 'privateIp', 'port'].includes(key))) throw new Error('Endpoint inválido.')
  const target = value as Target
  targetUrl(target)
  return target
}
export function config(demo = false): Config {
  const port = Number(demo ? (process.env.VPS_DEMO_PORT ?? 4173) : (process.env.VPS_PORT ?? 4310))
  if (!Number.isSafeInteger(port) || port < 1 || port > 65535) throw new Error('Porta de escuta inválida.')
  const origin = new URL(demo ? `http://127.0.0.1:${port}` : (process.env.VPS_ORIGIN ?? `http://127.0.0.1:${port}`))
  if (!['http:', 'https:'].includes(origin.protocol) || origin.href !== origin.origin + '/' ||
      (origin.protocol === 'http:' && origin.hostname !== '127.0.0.1' && origin.hostname !== 'localhost')) throw new Error('Origem inválida.')
  const raw: unknown = !demo && process.env.VPS_CONFIG ? JSON.parse(readFileSync(process.env.VPS_CONFIG, 'utf8')) : {}
  if (!isObject(raw) || Object.keys(raw).some(key => !['mounts', 'interfaces', 'services', 'netdata', 'retentionDays', 'rules'].includes(key))) throw new Error('Configuração inválida.')
  const services = raw.services === undefined ? [] : raw.services
  if (!Array.isArray(services) || services.length > 16) throw new Error('Lista de serviços inválida.')
  const targets = services.map(endpoint)
  if (new Set(targets.map(target => target.id)).size !== targets.length) throw new Error('IDs de serviço duplicados.')
  const retentionDays = raw.retentionDays ?? 30
  if (typeof retentionDays !== 'number' || !Number.isInteger(retentionDays) || retentionDays < 1 || retentionDays > 30) throw new Error('Retenção inválida.')
  const rules = raw.rules ?? {}
  if (!isObject(rules) || Object.entries(rules).some(([key, value]) => {
    if (!['cpu', 'memory', 'swap', 'disk'].includes(key) || !isObject(value) ||
        Object.keys(value).some(field => !['direction', 'warning', 'critical', 'durationMs', 'hysteresis'].includes(field))) return true
    const { direction, warning, critical, durationMs, hysteresis } = value
    const bounded = (number: unknown, min: number, max: number): number is number =>
      typeof number === 'number' && Number.isFinite(number) && number >= min && number <= max
    return !bounded(warning, 0, 100) || !bounded(critical, 0, 100) || !bounded(hysteresis, 0, 20) ||
      !bounded(durationMs, 5000, 3600_000) || (direction === 'upper' ? critical <= warning || hysteresis > warning
        : direction === 'lower' ? critical >= warning || warning + hysteresis > 100 : true)
  })) throw new Error('Regras de alerta inválidas.')
  return {
    retentionDays, rules: rules as Record<string, MetricRule>,
    port, origin: origin.origin, demo, db: demo ? ':memory:' : resolve(process.env.VPS_DB ?? 'data/monitor.sqlite'),
    mounts: strings(raw.mounts ?? ['/'], value => value.length <= 200 && isAbsolute(value) && !/[\x00-\x1f]/.test(value)),
    interfaces: strings(raw.interfaces ?? [], value => /^[\w.-]{1,15}$/.test(value) && value !== 'lo'),
    services: targets, netdata: raw.netdata === undefined ? undefined : endpoint({ ...(isObject(raw.netdata) ? raw.netdata : { invalid: true }), id: 'netdata' }),
  }
}
