import assert from 'node:assert/strict'
import test from 'node:test'
import { day, openStore } from '../apps/server/store.ts'
import { serviceInterval } from '../packages/shared/model.ts'

test('VM-01: pagina 24 h completas e calcula a cobertura na mesma janela', () => {
  const store = openStore(':memory:')
  try {
    const to = 50 * day
    function check(at: number, ok = true) {
      store.addCheck({ id: 'fixture', at, ok, status: ok ? 200 : 503, latency: 25, failures: 0, checks: 0, successes: 0 })
    }
    store.transaction(() => {
      check(to - day, false)
      check(to + 1, false)
      for (let i = 0; i < 2880; i++) check(to - i * serviceInterval, i !== 0)
    })
    let page = store.checkHistory('fixture', to)
    assert.equal(page.checks.length, 120)
    assert.equal(page.summary.checks, 2880)
    assert.equal(page.summary.availability, 2879 / 2880)
    assert.equal(page.summary.missingSlots, 0)
    assert.equal(page.buckets.length, 96)
    const times = new Set<number>()
    for (;;) {
      for (const row of page.checks) times.add(row.at)
      if (page.nextBefore === null) break
      page = store.checkHistory('fixture', to, page.nextBefore)
    }
    assert.equal(times.size, 2880)
    assert.equal(store.service('fixture', to)?.status, 503)
    assert.equal(store.checkHistory('ausente', to).summary.availability, null)

    // A retenção cruza a janela e remove apenas as observações antigas.
    store.prune(to + 30 * day - 3 * serviceInterval)
    const partial = store.checkHistory('fixture', to)
    assert.equal(partial.summary.observedSlots, 4)
    assert.equal(partial.summary.missingSlots, 2876)
    assert.equal(partial.buckets[0].avgLatency, null)
  } finally {
    store.db.close()
  }
})
