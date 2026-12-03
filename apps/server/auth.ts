import { randomBytes, scrypt, createHash, timingSafeEqual } from 'node:crypto'
import type { FastifyReply, FastifyRequest } from 'fastify'
import type { Store } from './store.ts'
import { minute } from './store.ts'

export const idle = 30 * minute
export const absolute = 8 * 60 * minute
const random = () => randomBytes(32).toString('hex')
const digest = (token: string) => createHash('sha256').update(token).digest('hex')
const derive = (password: string, salt: string) => new Promise<Buffer>((resolve, reject) => {
  scrypt(password, salt, 64, { N: 32768, r: 8, p: 2, maxmem: 64 * 1024 * 1024 },
    (error, value) => error ? reject(error) : resolve(value))
})

export async function createAccount(store: Store, name: string, password: string) {
  if (!/^[\w.-]{1,64}$/.test(name) || Buffer.byteLength(password) < 14 || Buffer.byteLength(password) > 256) throw new Error('Usuário inválido ou senha fora do intervalo de 14 a 256 bytes.')
  const salt = random()
  const hash = (await derive(password, salt)).toString('hex')
  store.transaction(() => {
    store.db.prepare('INSERT INTO account VALUES (1, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET name=excluded.name, salt=excluded.salt, hash=excluded.hash')
      .run(name, salt, hash)
    store.db.exec('DELETE FROM sessions')
  })
}

export function auth(store: Store, secure: boolean) {
  const cookie = secure ? '__Host-vps_session' : 'vps_session'
  const attributes = `Path=/; HttpOnly; SameSite=Strict${secure ? '; Secure' : ''}`
  const account = store.db.prepare('SELECT name, salt, hash FROM account WHERE id=1')
  const create = store.db.prepare('INSERT INTO sessions VALUES (?, ?, ?, ?)')
  const get = store.db.prepare('SELECT csrf, created, seen FROM sessions WHERE token=?')
  const touch = store.db.prepare('UPDATE sessions SET seen=? WHERE token=?')
  const remove = store.db.prepare('DELETE FROM sessions WHERE token=?')
  const expire = store.db.prepare('DELETE FROM sessions WHERE seen<=? OR created<=?')
  const dummySalt = random()
  let verifying = 0
  function token(request: FastifyRequest) {
    const value = request.headers.cookie?.split(';').map(item => item.trim()).find(item => item.startsWith(cookie + '='))?.slice(cookie.length + 1)
    return value && /^[a-f0-9]{64}$/.test(value) ? digest(value) : null
  }

  return {
    async login(name: string, password: string, request: FastifyRequest, reply: FastifyReply, now: number) {
      if (verifying >= 2) return reply.code(429).send({ error: 'Tente novamente em instantes.' })
      verifying++
      try {
        const row = account.get() as { name: string; salt: string; hash: string } | undefined
        const key = await derive(password, row?.salt ?? dummySalt)
        if (!row || !timingSafeEqual(key, Buffer.from(row.hash, 'hex')) || row.name !== name || account.get()?.hash !== row.hash) {
          return reply.code(401).send({ error: 'Credenciais inválidas.' })
        }
        const secret = random()
        const csrf = random()
        store.transaction(() => {
          const previous = token(request)
          if (previous) remove.run(previous)
          expire.run(now - idle, now - absolute)
          create.run(digest(secret), csrf, now, now)
          store.db.exec('DELETE FROM sessions WHERE token IN (SELECT token FROM sessions ORDER BY created DESC LIMIT -1 OFFSET 64)')
        })
        return reply.header('Set-Cookie', `${cookie}=${secret}; ${attributes}; Max-Age=${absolute / 1000}`).send({ csrf })
      } finally {
        verifying--
      }
    },
    session(request: FastifyRequest, now: number) {
      const key = token(request)
      if (!key) return null
      const row = get.get(key) as { csrf: string; created: number; seen: number } | undefined
      if (!row || now - row.created >= absolute || now - row.seen >= idle) return null
      return { csrf: row.csrf, key, touch: () => { if (now > row.seen) touch.run(now, key) } }
    },
    logout(key: string, reply: FastifyReply) {
      remove.run(key)
      return reply.header('Set-Cookie', `${cookie}=; ${attributes}; Max-Age=0`).code(204).send()
    },
  }
}

export function rateLimiter(max: number, window: number) {
  let deadline = 0
  const attempts = new Map<string, number>()
  return (key: string, now: number) => {
    if (now >= deadline) {
      attempts.clear()
      deadline = now + window
    }
    const count = attempts.get(key) ?? 0
    if (count >= max || (!attempts.has(key) && attempts.size >= 1024)) return false
    attempts.set(key, count + 1)
    return true
  }
}
