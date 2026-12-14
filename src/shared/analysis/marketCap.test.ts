import { test } from 'node:test'
import assert from 'node:assert/strict'
import { setLang } from '../i18n.ts'
import { isGap, type Daily } from './asof.ts'
import { marketCap, shareAnchor } from './marketCap.ts'
import type { Fundamentals, SecValue } from '../sec/normalize.ts'

setLang('de')
const sv = (value: number, extra: Partial<SecValue> = {}): SecValue => ({
  value, end: '2024-04-28', filed: '2024-05-20', form: '10-Q', accn: 'a', tag: 'EntityCommonStockSharesOutstanding', mark: 'exact', ...extra
})
const fund = (latest: Fundamentals['latest'], currency = 'USD'): Fundamentals => ({
  cik: '1', name: 'X', sic: 3571, currency, asOf: 0, lastReport: null, lastAnnual: null, yearEnds: [], annual: {}, balances: {}, latest, notReported: {}
})
const day = Date.UTC(2024, 5, 3, 14) / 1000
const daily = (currency = 'USD'): Daily => ({
  symbol: 'X', currency, source: 'Alpaca', timeZone: 'America/New_York',
  candles: [100, 120].map((close, i) => ({ time: day + i * 86400, open: close, high: close, low: close, close, volume: 1 }))
})

test('market cap = last close x share count x split factor', () => {
  const c = marketCap(daily(), fund({ shares: sv(2.4e9) }), 10)
  assert.ok(!isGap(c))
  assert.equal(c.value, 2_880_000_000_000)
  assert.equal(c.price, 120)
  assert.equal(c.date, '2024-06-04')
  assert.equal(c.approx, undefined)
})

test('market cap gaps: splits unknown, currency differs, no share count, no prices', () => {
  assert.deepEqual(marketCap(daily(), fund({ shares: sv(1) }), { what: 'Splits', reason: 'x' }), { what: 'Börsenwert', reason: 'Splits nicht bekannt' })
  assert.deepEqual(marketCap(daily('USD'), fund({ shares: sv(1) }, 'EUR'), 1), { what: 'Börsenwert', reason: 'Währung – folgt in Teil 2-2' })
  // GOOGL and PLTR have no cover count; the normalizer then reports no share count at all
  assert.deepEqual(marketCap(daily(), fund({}), 1), { what: 'Börsenwert', reason: 'Aktienzahl nicht gemeldet' })
  assert.deepEqual(marketCap({ ...daily(), candles: [] }, fund({ shares: sv(1) }), 1), { what: 'Börsenwert', reason: 'Keine Kurse' })
})

test('a substitute share count (weighted average) makes the market cap approximate', () => {
  const c = marketCap(daily(), fund({ shares: sv(1e9, { mark: 'substitute', meaning: 'x' }) }), 1)
  assert.ok(!isGap(c))
  assert.equal(c.approx, true)
})

test('share anchor: cover count counts from its end, a substitute from its filing (no split counted twice)', () => {
  assert.equal(shareAnchor(fund({ shares: sv(1, { end: '2024-04-28', filed: '2024-08-28' }) })), '2024-04-28')
  assert.equal(shareAnchor(fund({ shares: sv(1, { end: '2024-04-28', filed: '2024-08-28', mark: 'substitute' }) })), '2024-08-28')
  assert.equal(shareAnchor(fund({})), null)
})
