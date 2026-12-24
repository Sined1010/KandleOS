import { test } from 'node:test'
import assert from 'node:assert/strict'
import { barLag, planAlarm } from './alarmPlan.ts'
import type { Alarm } from '../shared/alarms.ts'

const a = (symbol: string): Alarm => ({ id: 'x', symbol, op: 'above', price: 1, createdAt: 0 })
const alpaca = { stockSource: 'alpaca' as const, yahooExtra: false, alpacaKeys: true }

test('crypto alarms are checked at Binance', () => {
  assert.deepEqual(planAlarm(a('BTCUSDT'), { stockSource: 'none', yahooExtra: false, alpacaKeys: false }), { source: 'binance', providerSymbol: 'BTCUSDT' })
})

test('US stocks go to Alpaca when it has keys, else they cannot be checked', () => {
  assert.deepEqual(planAlarm(a('AAPL'), alpaca), { source: 'alpaca', providerSymbol: 'AAPL' })
  assert.deepEqual(planAlarm(a('AAPL'), { ...alpaca, alpacaKeys: false }), { skip: 'source' })
})

test('with the Yahoo extra, what Alpaca lacks goes to Yahoo', () => {
  assert.deepEqual(planAlarm(a('SAP.DE'), { ...alpaca, yahooExtra: true }), { source: 'yahoo', providerSymbol: 'SAP.DE' })
})

test('Alpaca writes share classes with a dot', () => {
  assert.deepEqual(planAlarm(a('BRK-B'), alpaca), { source: 'alpaca', providerSymbol: 'BRK.B' })
})

test('stocks switched off: a stock alarm cannot be checked', () => {
  assert.deepEqual(planAlarm(a('AAPL'), { stockSource: 'none', yahooExtra: false, alpacaKeys: false }), { skip: 'source' })
  assert.deepEqual(planAlarm(a('AAPL'), { stockSource: 'yahoo', yahooExtra: false, alpacaKeys: false }), { source: 'yahoo', providerSymbol: 'AAPL' })
})

test('only Alpaca bars are looked at again: the free plan sends all exchanges 15 minutes late', () => {
  assert.equal(barLag('alpaca'), 1200)
  assert.equal(barLag('yahoo'), 0)
  assert.equal(barLag('binance'), 0)
})

test('Yahoo writes US share classes with a dash and keeps exchange suffixes', () => {
  const yahoo = { stockSource: 'yahoo' as const, yahooExtra: false, alpacaKeys: false }
  assert.deepEqual(planAlarm(a('BRK.B'), yahoo), { source: 'yahoo', providerSymbol: 'BRK-B' })
  assert.deepEqual(planAlarm(a('BMW.F'), yahoo), { source: 'yahoo', providerSymbol: 'BMW.F' })
  assert.deepEqual(planAlarm(a('^GSPC'), yahoo), { source: 'yahoo', providerSymbol: '^GSPC' })
})
