import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const css = readFileSync(new URL('../apps/web/style.css', import.meta.url), 'utf8')
const tokens = (body: string) => Object.fromEntries(Array.from(
  body.matchAll(/--([a-z-]+):\s*(#[\da-f]{6}|var\(--[a-z-]+\));/gi), match => [match[1], match[2]]))
const light = tokens(css.match(/:root\s*\{([^}]+)/)![1])
const dark = { ...light, ...tokens(css.match(/:root\[data-theme="dark"\]\s*\{([^}]+)/)![1]) }

function contrast(a: string, b: string) {
  function luminance(hex: string) {
    const channels = hex.slice(1).match(/../g)!.map(pair => parseInt(pair, 16) / 255)
    const linear = channels.map(channel => channel <= .04045 ? channel / 12.92 : ((channel + .055) / 1.055) ** 2.4)
    return .2126 * linear[0] + .7152 * linear[1] + .0722 * linear[2]
  }
  const colors = [luminance(a), luminance(b)].sort((x, y) => y - x)
  return (colors[0] + .05) / (colors[1] + .05)
}
test('Contraste dos tokens de texto, estados, gráfico e foco nos dois temas', () => {
  const text = [
    ['ink', 'page'], ['ink', 'surface'], ['muted', 'page'], ['muted', 'surface'], ['muted', 'surface-alt'],
    ['accent', 'surface'], ['ok', 'ok-bg'], ['warn', 'warn-bg'], ['danger', 'danger-bg'],
    ['side-text', 'navy'], ['side-muted', 'navy'], ['signal', 'side-hover'], ['navy', 'signal'],
  ]
  const graphics = [['chart-alt', 'surface'], ['accent', 'surface'], ['focus', 'surface'], ['focus', 'page']]
  for (const theme of [light, dark]) {
    function color(name: string): string {
      const value = theme[name]
      return value.startsWith('var(--') ? color(value.slice(6, -1)) : value
    }
    for (const [a, b] of text) assert.ok(contrast(color(a), color(b)) >= 4.5, `${a} sobre ${b}`)
    for (const [a, b] of graphics) assert.ok(contrast(color(a), color(b)) >= 3, `${a} sobre ${b}`)
  }
})
