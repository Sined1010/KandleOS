import { test } from 'node:test'
import assert from 'node:assert/strict'
import { portfolioRiskOf } from './portfolio.ts'
import type { PriceSeries } from './risk.ts'

const dates = (n: number) => Array.from({ length: n }, (_, i) => new Date(Date.UTC(2026, 0, 2 + i)).toISOString().slice(0, 10))
const moving = (label: string, n: number, phase: number): PriceSeries => ({
  label,
  dates: dates(n),
  values: Array.from({ length: n }, (_, i) => 100 + Math.sin(i * 0.7 + phase) * 5 + i * 0.2),
  perYear: 252,
})
const still = (label: string, n: number): PriceSeries => ({ label, dates: dates(n), values: Array(n).fill(100), perYear: 252 })

test('variance shares of an equal-weight portfolio sum to 100', () => {
  const r = portfolioRiskOf([moving('A', 60, 0), moving('B', 60, 1.3), moving('C', 60, 2.9)].map((series) => ({ series, weight: 1 })))
  assert.ok(!('error' in r))
  const sum = r.holdings.reduce((s, h) => s + (h.variance_share_pct as number), 0)
  assert.ok(Math.abs(sum - 100) <= 0.05)
  assert.equal(r.effective_holdings.by_weight, 3)
})

test('a still portfolio has no shares', () => {
  const r = portfolioRiskOf([still('A', 60), still('B', 60)].map((series) => ({ series, weight: 1 })))
  assert.ok(!('error' in r))
  assert.ok(r.holdings.every((h) => h.variance_share_pct === null))
  assert.equal(r.effective_holdings.by_risk, null)
})

test('too few shared dates is an error', () => {
  const a = moving('A', 30, 0)
  const b: PriceSeries = { ...moving('B', 30, 1), dates: dates(60).slice(25, 55) }
  assert.ok('error' in portfolioRiskOf([a, b].map((series) => ({ series, weight: 1 }))))
})

test('a negative weight is refused', () => {
  const r = portfolioRiskOf([{ series: moving('A', 60, 0), weight: 1 }, { series: moving('B', 60, 1), weight: -1 }])
  assert.ok('error' in r)
  assert.match(r.error, /negative weight/)
})
