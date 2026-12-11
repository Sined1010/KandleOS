import { test } from 'node:test'
import assert from 'node:assert/strict'
import { relativeOf, riskOf, type PriceSeries } from './risk.ts'

const dates = (n: number) => Array.from({ length: n }, (_, i) => new Date(Date.UTC(2026, 0, 2 + i)).toISOString().slice(0, 10))
const zigzag = (n: number) => Array.from({ length: n }, (_, i) => 100 + (i % 2 ? 3 : -2) + i * 0.1)

test('riskOf gives percent, not fractions', () => {
  const s: PriceSeries = { label: 'X', dates: ['2026-01-02', '2026-01-05', '2026-01-06'], values: [100, 110, 99], perYear: 252 }
  const r = riskOf(s)
  assert.ok(!('error' in r))
  assert.equal(r.total_return_pct, -1)
  assert.equal(r.max_drawdown?.depth_pct, -10)
  assert.equal(r.max_drawdown?.peak, '2026-01-05')
  assert.equal(r.max_drawdown?.trough, '2026-01-06')
  assert.equal(r.max_drawdown?.recovered, null)
  assert.equal(r.best_day?.return_pct, 10)
})

test('riskOf refuses a non-positive close', () => {
  assert.ok('error' in riskOf({ label: 'X', dates: dates(3), values: [1, 0, 2], perYear: 252 }))
})

test('riskOf gives no VaR below 100 returns', () => {
  const r = riskOf({ label: 'X', dates: dates(60), values: zigzag(60), perYear: 252 })
  assert.ok(!('error' in r))
  assert.equal(r.var_95_1d_pct, null)
  assert.ok(r.notes.length > 0)
})

test('relativeOf of a series with itself has beta and correlation 1', () => {
  const s: PriceSeries = { label: 'X', dates: dates(100), values: zigzag(100), perYear: 252 }
  const r = relativeOf(s, { ...s, label: 'Y' })
  assert.ok(!('error' in r))
  assert.ok(Math.abs(r.beta - 1) < 1e-9)
  assert.ok(Math.abs(r.correlation - 1) < 1e-9)
})
