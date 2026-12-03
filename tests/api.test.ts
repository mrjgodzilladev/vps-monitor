import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { makeApp } from '../apps/server/app.ts'
import { createAccount, idle, absolute } from '../apps/server/auth.ts'
import { day, minute, openStore } from '../apps/server/store.ts'

const origin = 'https://monitor.example.test'
const config = { port: 4310, origin, db: ':memory:', mounts: [], interfaces: [], services: [], demo: false }
const credentials = { name: 'operator', password: 'fixture-password-for-test' }

test('Rotas protegidas, credenciais, cookie, CORS, CSRF e revogação', async t => {
  const { app, store } = makeApp(config)
  t.after(() => app.close())
  await createAccount(store, credentials.name, credentials.password)
  for (const url of ['/api/state', '/api/history', '/api/settings', '/api/services/test']) {
    assert.equal((await app.inject({ url })).statusCode, 401)
  }
  const login = (payload: typeof credentials, sender = origin) =>
    app.inject({ method: 'POST', url: '/api/login', headers: { origin: sender }, payload })
  assert.equal((await login(credentials, 'https://other.example.test')).statusCode, 403)
  assert.equal((await login({ ...credentials, password: 'invalid' })).statusCode, 401)
  const loggedIn = await login(credentials)
  assert.equal(loggedIn.statusCode, 200)
  const session = String(loggedIn.headers['set-cookie'])
  assert.match(session, /__Host-vps_session=.+; Path=\/; HttpOnly; SameSite=Strict; Secure/)
  const cookie = session.split(';')[0]
  const csrf = loggedIn.json().csrf
  const state = await app.inject({ url: '/api/state', headers: { cookie } })
  assert.equal(state.statusCode, 200)
  assert.equal(state.headers['cache-control'], 'no-store')
  assert.match(String(state.headers['content-security-policy']), /frame-ancestors 'none'/)
  assert.equal((await app.inject({ url: '/api/state', headers: { cookie, origin: 'https://other.example.test' } })).statusCode, 403)
  assert.equal((await app.inject({ url: '/api/history?range=unknown', headers: { cookie } })).statusCode, 400)
  // Reserved punctuation is processed as data by the parameterized history query.
  const history = await app.inject({ url: '/api/history?' + new URLSearchParams({ key: "disk:/quoted'mount" }), headers: { cookie } })
  assert.deepEqual(history.json().points, [])
  const logout = (headers: Record<string, string>) => app.inject({ method: 'POST', url: '/api/logout', headers: { cookie, ...headers } })
  assert.equal((await logout({ origin })).statusCode, 403)
  assert.equal((await logout({ 'x-csrf-token': csrf })).statusCode, 403)
  assert.equal((await logout({ origin, 'x-csrf-token': csrf })).statusCode, 204)
  assert.equal((await app.inject({ url: '/api/state', headers: { cookie } })).statusCode, 401)
})
test('Sessão expira por inatividade e idade absoluta; polling passivo não renova', async t => {
  let now = 60 * day
  const { app, store } = makeApp(config, () => now)
  t.after(() => app.close())
  await createAccount(store, credentials.name, credentials.password)
  async function signIn() {
    const response = await app.inject({ method: 'POST', url: '/api/login', headers: { origin }, payload: credentials })
    return String(response.headers['set-cookie']).split(';')[0]
  }
  const passive = await signIn()
  now += idle - minute
  assert.equal((await app.inject({ url: '/api/state', headers: { cookie: passive } })).statusCode, 200)
  now += minute
  assert.equal((await app.inject({ url: '/api/state', headers: { cookie: passive } })).statusCode, 401)
  const active = await signIn()
  const begin = now
  const fetchState = () => app.inject({ url: '/api/state', headers: { cookie: active, 'x-user-active': '1' } })
  while (now + 15 * minute < begin + absolute) {
    now += 15 * minute
    assert.equal((await fetchState()).statusCode, 200)
  }
  now = begin + absolute
  assert.equal((await fetchState()).statusCode, 401)
})
test('Limite de login usa o endereço do socket e desconsidera proxies arbitrários', async t => {
  const { app } = makeApp(config)
  t.after(() => app.close())
  for (let index = 0; index < 9; index++) {
    const result = await app.inject({
      method: 'POST', url: '/api/login', headers: { origin, 'x-forwarded-for': `10.0.0.${index}` }, payload: credentials,
    })
    assert.equal(result.statusCode, index < 8 ? 401 : 429)
  }
})
test('Demonstração isolada e fechamento aguarda tarefas em execução', async () => {
  const { app, store } = makeApp({ ...config, demo: true })
  await app.ready()
  const state = (await app.inject({ url: '/api/state' })).json()
  assert.equal(state.demo, true)
  assert.equal(state.services.length, 3)
  assert.ok(state.incidents.some((item: { resolved: number }) => item.resolved))
  assert.equal((await app.inject({ method: 'POST', url: '/api/login', headers: { origin }, payload: credentials })).statusCode, 404)
  await app.close()
  assert.throws(() => store.db.prepare('SELECT 1'))
})

test('Fechamento aguarda a coleta Linux inicial e preserva o histórico', { skip: process.platform !== 'linux' }, async () => {
  const directory = await mkdtemp(join(tmpdir(), 'vps-close-'))
  const path = join(directory, 'monitor.sqlite')
  const { app } = makeApp({ ...config, db: path })
  try {
    await app.ready()
    await app.close()
    const reopened = openStore(path)
    try {
      assert.ok(reopened.history(minute, minute, Date.now() - 2 * minute, Date.now(), ['memory']).length > 0)
    } finally { reopened.db.close() }
  } finally { await rm(directory, { recursive: true, force: true }) }
})
