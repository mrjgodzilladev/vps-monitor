import assert from 'node:assert/strict'
import { test } from 'node:test'
import { spawn } from 'node:child_process'
import { mkdir, writeFile } from 'node:fs/promises'
import { createServer } from 'node:net'
import { once } from 'node:events'
import { makeApp } from '../apps/server/app.ts'
import { createAccount } from '../apps/server/auth.ts'

class WebDriverError extends Error {
  constructor(code: string | undefined, message: string) {
    super(message)
    this.code = code
  }

  readonly code: string | undefined
}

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
  const demoSettings = { ...settings, port: 0, demo: true }
  const demo = makeApp(demoSettings)
  t.after(async () => { await Promise.all([live.app.close(), demo.app.close()]) })
  const password = 'fixture-password-for-browser'
  await createAccount(live.store, 'operator', password)
  await live.app.listen({ host: '127.0.0.1', port })
  const demoOrigin = await demo.app.listen({ host: '127.0.0.1', port: 0 })
  demoSettings.origin = demoOrigin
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
    if (!response.ok) {
      throw new WebDriverError(value?.error, `${method} ${path}: ${value?.message ?? `WebDriver HTTP ${response.status}`}`)
    }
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
    return until(async () => {
      try {
        const result = await wd<Record<string, string>>('/element', 'POST', { using: 'css selector', value: selector })
        return result[elementKey]
      } catch (error) {
        if (error instanceof WebDriverError && error.code === 'no such element') return ''
        throw error
      }
    })
  }
  const click = async (selector: string) => wd(`/element/${await element(selector)}/click`, 'POST', {})
  const type = async (selector: string, value: string) => wd(`/element/${await element(selector)}/value`, 'POST', { text: value })
  async function setChartDetails(open: boolean) {
    const before = open ? 'details.details:not([open])' : 'details.details[open]'
    const after = open ? 'details.details[open] table' : 'details.details:not([open])'
    for (let attempt = 1; attempt <= 3; attempt++) {
      try {
        await click(before + ' > summary')
      } catch (error) {
        // Changing the range can unmount the summary after Find Element returns.
        if (attempt === 3 || !(error instanceof WebDriverError) || error.code !== 'stale element reference') throw error
        continue
      }
      await element(after)
      return
    }
  }
  await visit(productionOrigin)
  await type('input[name="name"]', 'operator')
  await type('input[name="password"]', password)
  await click('button[type="submit"], form button')
  await until(() => execute<boolean>('return document.querySelector("h1")?.textContent === "Visão geral"'))
  await click('button:has(svg.lucide-log-out)')
  await element('input[name="password"]')

  await visit(demoOrigin)
  await element('svg.chart')
  const press = (value: string) => wd('/actions', 'POST', { actions: [{ type: 'key', id: 'keyboard',
    actions: [{ type: 'keyDown', value }, { type: 'keyUp', value }] }] })
  await press('\uE004')
  assert.equal(await execute("return document.activeElement?.classList.contains('skip')"), true)
  await press('\uE007')
  assert.equal(await execute("return document.activeElement?.id"), 'main')
  await element('.demo')
  await click('.period button:nth-child(2)')
  await until(() => execute<boolean>('return document.querySelector(".chart")?.getAttribute("aria-label")?.includes("6 h")'))
  await setChartDetails(true)
  await setChartDetails(false)
  const sizes = [[1440, 950], [1280, 800], [768, 1024], [390, 844]]
  for (const [width, height] of sizes) {
    await wd('/window/rect', 'POST', { width, height })
    assert.equal(await execute('return document.documentElement.scrollWidth <= innerWidth'), true)
    if (process.env.VPS_SCREENSHOTS === '1') {
      await mkdir('docs/screenshots', { recursive: true })
      await writeFile(`docs/screenshots/overview-${width}.png`, Buffer.from(await wd<string>('/screenshot'), 'base64'))
    }
  }
  for (const page of ['resources', 'storage', 'network', 'containers', 'services', 'incidents', 'capacity', 'system', 'reports', 'security', 'settings']) {
    await click(`nav a[href="#${page}"]`)
    await element(`nav a[href="#${page}"][aria-current="page"]`)
    if (page === 'services') {
      await click('button.text-button')
      await element('table[aria-label="Verificações de Gateway"]')
      await click('.checks summary')
      await element('table[aria-label="Cobertura e latência por período"]')
      if (process.env.VPS_SCREENSHOTS === '1') {
        await wd('/window/rect', 'POST', { width: 1440, height: 1000 })
        await execute('window.scrollTo(0, 0)')
        await writeFile('docs/screenshots/services-1440.png', Buffer.from(await wd<string>('/screenshot'), 'base64'))
        await wd('/window/rect', 'POST', { width: 390, height: 844 })
      }
      await click('.checks summary')
      await click('.history-pages button:last-child')
      await element('.history-pages button + button')
    }
    if (page === 'capacity') {
      await type('input[name="name"]', 'Projeto Web')
      await click('.studio-form button')
      await element('table[aria-label="Comparação"]')
      if (process.env.VPS_SCREENSHOTS === '1') {
        await wd('/window/rect', 'POST', { width: 1440, height: 1000 })
        await execute('window.scrollTo(0, 0)')
        await writeFile('docs/screenshots/capacity-1440.png', Buffer.from(await wd<string>('/screenshot'), 'base64'))
      }
    }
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
