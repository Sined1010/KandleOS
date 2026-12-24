import { test } from 'node:test'
import assert from 'node:assert/strict'
import { setLang } from '../i18n.ts'
import { isGap, type Daily } from './asof.ts'
import { isAdr, marketCap, priceUnit, shareAnchor } from './marketCap.ts'
import type { Fundamentals, SecValue } from '../sec/normalize.ts'

setLang('de')
const sv = (value: number, extra: Partial<SecValue> = {}): SecValue => ({
  value, end: '2024-04-28', filed: '2024-05-20', form: '10-Q', accn: 'a', tag: 'EntityCommonStockSharesOutstanding', mark: 'exact', ...extra
})
const fund = (latest: Fundamentals['latest'], currency = 'USD'): Fundamentals => ({
  cik: '1', name: 'X', sic: 3571, taxonomy: 'us-gaap', currency, asOf: 0, lastReport: null, lastAnnual: null, yearEnds: [], annual: {}, balances: {}, latest, notReported: {}
})
const day = Date.UTC(2024, 5, 3, 14) / 1000
const daily = (currency = 'USD'): Daily => ({
  symbol: 'X', currency, source: 'Alpaca', timeZone: 'America/New_York',
  candles: [100, 120].map((close, i) => ({ time: day + i * 86400, open: close, high: close, low: close, close, volume: 1 }))
})

test('market cap = last close x share count x split factor', () => {
  const c = marketCap(daily(), fund({ shares: sv(2.4e9) }), 10, null)
  assert.ok(!isGap(c))
  assert.equal(c.value, 2_880_000_000_000)
  assert.equal(c.date, '2024-06-04')
  assert.equal(c.approx, undefined)
})

test('market cap gaps: splits unknown, currency differs without a rate, no share count, no prices', () => {
  assert.deepEqual(marketCap(daily(), fund({ shares: sv(1) }), { what: 'Splits', reason: 'Splits nicht bekannt' }, null), { what: 'Börsenwert', reason: 'Splits nicht bekannt' })
  // The source was down: the report must not read as if nobody knew the splits (24.12.).
  assert.deepEqual(marketCap(daily(), fund({ shares: sv(1) }), { what: 'Splits', reason: 'Quelle hat nicht geantwortet' }, null), { what: 'Börsenwert', reason: 'Quelle hat nicht geantwortet' })
  assert.deepEqual(marketCap(daily('USD'), fund({ shares: sv(1) }, 'EUR'), 1, null), { what: 'Börsenwert', reason: 'Wechselkurs nicht verfügbar' })
  assert.deepEqual(marketCap(daily('USD'), fund({ shares: sv(1) }, 'EUR'), 1, { what: 'Wechselkurs', reason: 'Kein Kurs' }), { what: 'Börsenwert', reason: 'Bestandteil fehlt: Wechselkurs (Kein Kurs)' })
  // GOOGL and PLTR have no cover count; the normalizer then reports no share count at all
  assert.deepEqual(marketCap(daily(), fund({}), 1, null), { what: 'Börsenwert', reason: 'Aktienzahl nicht gemeldet' })
  assert.deepEqual(marketCap({ ...daily(), candles: [] }, fund({ shares: sv(1) }), 1, null), { what: 'Börsenwert', reason: 'Keine Kurse' })
})

test('a substitute share count (weighted average) makes the market cap approximate', () => {
  const c = marketCap(daily(), fund({ shares: sv(1e9, { mark: 'substitute', meaning: 'x' }) }), 1, null)
  assert.ok(!isGap(c))
  assert.equal(c.approx, true)
})

test('share anchor: cover count counts from its end, a substitute from its filing (no split counted twice)', () => {
  assert.equal(shareAnchor(fund({ shares: sv(1, { end: '2024-04-28', filed: '2024-08-28' }) })), '2024-04-28')
  assert.equal(shareAnchor(fund({ shares: sv(1, { end: '2024-04-28', filed: '2024-08-28', mark: 'substitute' }) })), '2024-08-28')
  assert.equal(shareAnchor(fund({})), null)
})

const annual = (form: string, currency = 'USD'): Fundamentals => ({ ...fund({ shares: sv(2e9) }, currency), lastAnnual: { end: '2024-12-31', filed: '2025-03-01', form } })

test('SHEL.L (GBp price, USD figures): pence to pounds first, then the ECB rate; the rate and its day stay with the cap', () => {
  assert.deepEqual(priceUnit('GBp'), { cur: 'GBP', div: 100 })
  assert.deepEqual(priceUnit('USD'), { cur: 'USD', div: 1 })
  const c = marketCap(daily('GBp'), annual('20-F'), 1, { rate: 1.25, date: '2024-06-03' })
  assert.ok(!isGap(c))
  // 120 pence = 1.20 GBP x 2e9 shares x 1.25 USD per GBP.
  assert.ok(Math.abs(c.value - 3e9) < 1e-3, String(c.value))
  assert.equal(c.currency, 'USD')
  assert.deepEqual(c.fx, { rate: 1.25, date: '2024-06-03', from: 'GBP' })
  // Pence for pound figures need no rate at all: a passed rate is not used.
  const gbp = marketCap(daily('GBp'), annual('20-F', 'GBP'), 1, null)
  assert.ok(!isGap(gbp))
  assert.ok(Math.abs(gbp.value - 2.4e9) < 1e-3)
  assert.equal(gbp.fx, undefined)
  const same = marketCap(daily('EUR'), annual('20-F', 'EUR'), 1, { rate: 9, date: 'x' })
  assert.ok(!isGap(same) && same.fx === undefined && same.value === 240e9)
})

test('isAdr: a US listing whose last annual report is a 20-F (also amended), never a 40-F or a home listing', () => {
  assert.equal(isAdr('BP', annual('20-F')), true)
  assert.equal(isAdr('TSM', annual('20-F/A')), true)
  // Canadian 40-F lines trade one to one (probe T0-2).
  assert.equal(isAdr('CNI', annual('40-F')), false)
  assert.equal(isAdr('SAP.DE', annual('20-F')), false)
  assert.equal(isAdr('MSFT', annual('10-K')), false)
  assert.equal(isAdr('BP', { ...annual('20-F'), lastAnnual: null }), false)
})

test('isAdr: a home-venue line found through a US ISIN (a depositary receipt like AHLA.DE) counts too, only with a 20-F', () => {
  assert.equal(isAdr('AHLA.DE', annual('20-F'), true), true)
  // A US 10-K firm on Xetra (APC.DE) keeps its one-to-one cap.
  assert.equal(isAdr('APC.DE', annual('10-K'), true), false)
  assert.equal(isAdr('AHLA.DE', annual('20-F'), false), false)
})
