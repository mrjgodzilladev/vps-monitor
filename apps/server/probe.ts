import { request as http } from 'node:http'
import { request as https } from 'node:https'
import { lookup } from 'node:dns/promises'
import type { TLSSocket } from 'node:tls'
import { isIP } from 'node:net'
import ipaddr from 'ipaddr.js'

export type Target = { id: string; url: string; privateIp?: string; port?: number }
const blocked = new Set(['100.100.100.200', '168.63.129.16', '169.254.169.254', '169.254.170.2', 'fd00:ec2::254', 'fd20:ce::254'])

export function allowedAddress(address: string, privateIp?: string) {
  const ip = ipaddr.process(address)
  const canonical = ip.toString()
  if (blocked.has(canonical)) return false
  const range = ip.range()
  return range === 'unicast' || (
    ['private', 'loopback', 'uniqueLocal'].includes(range) &&
    privateIp !== undefined && canonical === ipaddr.process(privateIp).toString()
  )
}

export function targetUrl(target: Target) {
  const url = new URL(target.url)
  const port = Number(url.port || (url.protocol === 'https:' ? 443 : 80))
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.hash ||
      (target.port === undefined ? ![80, 443].includes(port) : target.port !== port)) {
    throw new Error('Destino HTTP inválido.')
  }
  if (target.privateIp !== undefined && (!isIP(target.privateIp) || !allowedAddress(target.privateIp, target.privateIp))) {
    throw new Error('IP explícito inválido.')
  }
  return url
}

export async function pinAddress(host: string, privateIp?: string, resolve: (host: string, options: { all: true }) => Promise<{ address: string; family: number }[]> = lookup) {
  const family = isIP(host)
  const candidates = family ? [{ address: host, family }] : await resolve(host, { all: true })
  if (!candidates.length || candidates.some(candidate => !allowedAddress(candidate.address, privateIp) ||
      (privateIp !== undefined && ipaddr.process(candidate.address).toString() !== ipaddr.process(privateIp).toString()))) {
    throw new Error('Endereço fora da política.')
  }
  return candidates[0]
}

export async function fetchTarget(target: Target, maxBytes: number, timeout = 4500, parent?: AbortSignal) {
  const start = performance.now()
  const timeoutSignal = AbortSignal.timeout(timeout)
  const signal = parent ? AbortSignal.any([parent, timeoutSignal]) : timeoutSignal
  signal.throwIfAborted()
  const url = targetUrl(target)
  const host = url.hostname.replace(/^\[|\]$/g, '')
  const resolve = pinAddress(host, target.privateIp)
  let abort: () => void = () => {}
  const deadline = new Promise<never>((_, reject) => {
    abort = () => reject(new Error('Tempo esgotado.'))
    signal.addEventListener('abort', abort, { once: true })
  })
  try {
    const address = await Promise.race([resolve, deadline])
    return await new Promise<{ status: number; body: string; latency: number; tlsExpiry?: number | null }>((accept, reject) => {
      const request = (url.protocol === 'https:' ? https : http)(url, {
        signal, agent: false, family: address.family, maxHeaderSize: 8192,
        lookup: (_hostname, _options, callback) => callback(null, address.address, address.family),
        method: maxBytes === 0 ? 'HEAD' : 'GET',
      }, response => {
        const status = response.statusCode ?? 0
        const latency = performance.now() - start
        if (maxBytes === 0) {
          const certificate = url.protocol === 'https:' ? (response.socket as TLSSocket | null)?.getPeerCertificate() : null
          const expiry = certificate?.valid_to ? Date.parse(certificate.valid_to) : NaN
          accept({ status, body: '', latency, tlsExpiry: Number.isFinite(expiry) ? expiry : null })
          response.destroy()
          return
        }
        const chunks: Buffer[] = []
        let bytes = 0
        response.on('error', reject)
        response.on('aborted', () => reject(new Error('Resposta interrompida.')))
        response.on('data', (chunk: Buffer) => {
          bytes += chunk.length
          if (bytes > maxBytes) {
            reject(new Error('Resposta excedeu limite.'))
            request.destroy()
            return
          }
          chunks.push(chunk)
        })
        response.on('end', () => accept({ status, body: Buffer.concat(chunks).toString(), latency }))
      })
      request.on('error', reject)
      request.end()
    })
  } finally {
    signal.removeEventListener('abort', abort)
  }
}

export type ProbeResult = { ok: boolean; status: number | null; latency: number; tlsExpiry?: number | null }
export async function probe(target: Target, signal?: AbortSignal): Promise<ProbeResult> {
  const start = performance.now()
  try {
    const { status, latency, tlsExpiry } = await fetchTarget(target, 0, 4500, signal)
    return { ok: status >= 200 && status < 300, status, latency, tlsExpiry }
  } catch {
    return { ok: false, status: null, tlsExpiry: null, latency: performance.now() - start }
  }
}
