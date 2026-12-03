import assert from 'node:assert/strict'
import { test } from 'node:test'
import { spawn } from 'node:child_process'
import { mkdir, writeFile } from 'node:fs/promises'
import { createServer } from 'node:net'
import { once } from 'node:events'
import { makeApp } from '../apps/server/app.ts'
import { createAccount } from '../apps/server/auth.ts'

async function until<T>(query: () => Promise<T>, attempts = 60) {
  for (let index = 0; index < attempts; index++) {
    const result = await query()
    if (result) return result
    await new Promise(resolve => setTimeout(resolve, 100))
  }
  throw new Error('Tempo limite aguardando navegador.')
}

test('Chromium: autenticação, navegação, temas, gráficos, preferências e incidentes', { timeout: 120_000 }, async t => {
  const temporary = createServer()
  await new Promise<void>((resolve, reject) => {
    temporary.once('error', reject)
    temporary.listen(0, '127.0.0.1', resolve)
  })
  const address = temporary.address()
  assert.ok(address && typeof address === 'object')
  temporary.close()
  await once(temporary, 'close')
  const origin = 'http://127.0.0.1'
  const { port: driverPort } = address
  const reserve = createServer()
  await new Promise<void>((resolve, reject) => {
    reserve.once('error', reject)
    reserve.listen(0, '127.0.0.1', resolve)
  })
  const serviceAddress = reserve.address()
  assert.ok(serviceAddress && typeof serviceAddress === 'object')
  reserve.close()
  await once(reserve, 'close')
  const { port } = serviceAddress
  const productionOrigin = origin + ':' + port
  const settings = { db: ':memory:', origin: productionOrigin, port, demo: false, mounts: ['/'], interfaces: [], services: [] }
  const live = makeApp(settings)
  const demo = makeApp({ ...settings, port: 0, demo: true })
  t.after(async () => { await Promise.all([live.app.close(), demo.app.close()]) })
  const password = 'fixture-password-for-browser'
  await createAccount(live.store, 'operator', password)
  await live.app.listen({ host: '127.0.0.1', port })
  const demoOrigin = await demo.app.listen({ host: '127.0.0.1', port: 0 })
  const driver = spawn(process.env.CHROMEDRIVER_BIN ?? 'chromedriver', [`--port=${driverPort}`, '--allowed-ips=127.0.0.1'], { stdio: ['ignore', 'ignore', 'inherit'] })
  let startupError: Error | undefined
  driver.on('error', error => { startupError = error })
  const base = `${origin}:${driverPort}`
  async function call<T>(path: string, method = 'GET', body?: object): Promise<T> {
    const response = await fetch(base + path, {
      method, headers: body ? { 'Content-Type': 'application/json' } : {},
      body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(30_000),
    })
    const { value } = await response.json()
    if (!response.ok) throw new Error(value?.message ?? `WebDriver HTTP ${response.status}`)
    return value
  }
  let closeBrowser: (() => Promise<unknown>) | undefined
  t.after(async () => {
    try { await closeBrowser?.() } catch { /* driver may already have exited */ }
    finally { driver.kill() }
  })
  await until(async () => {
    if (startupError) throw startupError
    return call<{ ready: boolean }>('/status').then(result => result.ready).catch(() => false)
  })
  const { sessionId } = await call<{ sessionId: string }>('/session', 'POST', {
    capabilities: { alwaysMatch: { browserName: 'chrome', 'goog:chromeOptions': {
      binary: process.env.CHROMIUM_BIN ?? '/usr/bin/chromium',
      args: ['--headless', '--disable-dev-shm-usage', '--no-first-run', '--window-size=1440,950'],
    } } },
  })
  const wd = <T>(path: string, method = 'GET', body?: object) => call<T>(`/session/${sessionId}${path}`, method, body)
  closeBrowser = () => wd('', 'DELETE')
  const execute = <T>(script: string, ...args: unknown[]) => wd<T>('/execute/sync', 'POST', { script, args })
  const visit = (url: string) => wd('/url', 'POST', { url })
  const elementKey = 'element-6066-11e4-a52e-4f735466cecf'
  async function element(selector: string) {
    return until(() => wd<Record<string, string>>('/element', 'POST', { using: 'css selector', value: selector })
      .then(result => result[elementKey]).catch(() => ''))
  }
  const click = async (selector: string) => wd(`/element/${await element(selector)}/click`, 'POST', {})
  const type = async (selector: string, value: string) => wd(`/element/${await element(selector)}/value`, 'POST', { text: value })
  await visit(productionOrigin)
  await type('input[name="name"]', 'operator')
  await type('input[name="password"]', password)
  await click('button[type="submit"], form button')
  await until(() => execute<boolean>('return document.querySelector("h1")?.textContent === "Visão geral"'))
  await click('button:has(svg.lucide-log-out)')
  await element('input[name="password"]')

  await visit(demoOrigin)
  await element('svg.chart')
  await element('.demo')
  await click('.period button:nth-child(2)')
  await until(() => execute<boolean>('return document.querySelector(".chart")?.getAttribute("aria-label")?.includes("6 h")'))
  await click('summary')
  await element('details[open] table')
  await click('summary')
  const sizes = [[1440, 950], [1280, 800], [768, 1024], [390, 844]]
  for (const [width, height] of sizes) {
    await wd('/window/rect', 'POST', { width, height })
    assert.equal(await execute('return document.documentElement.scrollWidth <= innerWidth'), true)
    if (process.env.VPS_SCREENSHOTS === '1') {
      await mkdir('docs/screenshots', { recursive: true })
      await writeFile(`docs/screenshots/overview-${width}.png`, Buffer.from(await wd<string>('/screenshot'), 'base64'))
    }
  }
  for (const page of ['resources', 'storage', 'network', 'containers', 'services', 'incidents', 'settings']) {
    await click(`nav a[href="#${page}"]`)
    await element(`nav a[href="#${page}"][aria-current="page"]`)
    if (page === 'incidents') {
      await element('table[aria-label="Incidentes registrados"]')
      assert.equal(await execute('return document.querySelectorAll("tbody tr").length >= 3'), true)
    }
  }
  await element('.settings-body select')
  for (const theme of ['dark', 'light', 'auto']) {
    await execute(`const select = document.querySelector('.settings-body select');
      select.value = arguments[0]; select.dispatchEvent(new Event('change', { bubbles: true }));`, theme)
    await until(() => execute<boolean>('return document.documentElement.dataset.theme === arguments[0]', theme))
  }
  await element('table[aria-label="Limites de alerta"]')
})
