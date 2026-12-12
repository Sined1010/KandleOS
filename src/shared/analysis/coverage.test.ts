import { test } from 'node:test'
import assert from 'node:assert/strict'
import { benchmarkFor, benchmarkReachable, coverageOf } from './coverage.ts'
import { setLang } from '../i18n.ts'

test('benchmarkFor picks the index of the market', () => {
  assert.equal(benchmarkFor('AAPL'), 'SPY')
  assert.equal(benchmarkFor('BRK.B'), 'SPY')
  assert.equal(benchmarkFor('SPY'), null)
  assert.equal(benchmarkFor('SAP.DE'), '^GDAXI')
  assert.equal(benchmarkFor('BMW.F'), '^GDAXI')
  assert.equal(benchmarkFor('ETHUSDT'), 'BTCUSDT')
  assert.equal(benchmarkFor('BTCUSDT'), null)
  assert.equal(benchmarkFor('ETHBTC'), null)
  assert.equal(benchmarkFor('VOD.L'), null)
})

test('the DAX needs Yahoo', () => {
  assert.equal(benchmarkReachable('^GDAXI', { source: 'alpaca', yahooExtra: false }), false)
  assert.equal(benchmarkReachable('^GDAXI', { source: 'alpaca', yahooExtra: true }), true)
  assert.equal(benchmarkReachable('BTCUSDT', { source: 'none', yahooExtra: false }), true)
})

const ctx = { source: 'alpaca' as const, yahooExtra: false, hasFinnhub: false, hasFred: false, hasModel: false }

test('a German share without Yahoo has no prices', () => {
  const rows = coverageOf('risk', ['SAP.DE'], ctx)
  assert.equal(rows.find((r) => r.part === 'candles')?.state, 'none')
  assert.equal(rows.find((r) => r.part === 'riskFree')?.state, 'none')
})

test('a crypto comparison is fully covered', () => {
  const rows = coverageOf('compare', ['ETHUSDT', 'SOLUSDT'], ctx)
  assert.ok(rows.filter((r) => r.part === 'candles').every((r) => r.state === 'full'))
  assert.equal(rows.find((r) => r.part === 'benchmark')?.state, 'full')
  assert.equal(rows.some((r) => r.part === 'events' || r.part === 'riskFree'), false)
})

test('US events without a Finnhub key are partial', () => {
  const rows = coverageOf('risk', ['AAPL'], ctx)
  assert.equal(rows.find((r) => r.part === 'events')?.state, 'partial')
  assert.equal(coverageOf('risk', ['AAPL'], { ...ctx, hasFinnhub: true }).find((r) => r.part === 'events')?.state, 'full')
})

test('coverage of scenarios without model says why', () => {
  setLang('de')
  const rows = coverageOf('scenarios', ['AAPL'], ctx)
  setLang('en')
  assert.deepEqual(rows.map((r) => r.part), ['candles', 'forecast'])
  const forecast = rows.find((r) => r.part === 'forecast')
  assert.equal(forecast?.state, 'none')
  assert.match(forecast?.reason ?? '', /Prognosemodell/)
  assert.equal(coverageOf('scenarios', ['AAPL'], { ...ctx, hasModel: true }).find((r) => r.part === 'forecast')?.state, 'full')
})

test('rating covers all parts', () => {
  assert.deepEqual(coverageOf('rating', ['AAPL'], ctx).map((r) => r.part), ['candles', 'benchmark', 'events', 'riskFree', 'forecast'])
  assert.deepEqual(coverageOf('thesis', ['AAPL'], ctx), [])
})
