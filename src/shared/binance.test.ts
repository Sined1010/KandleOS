import { test } from 'node:test'
import assert from 'node:assert/strict'
import { BINANCE_TF, kline } from './binance.ts'

test('kline maps a Binance row', () => {
  assert.deepEqual(kline([1700000000000, '1.5', '2', '1', '1.8', '10']), { time: 1700000000, open: 1.5, high: 2, low: 1, close: 1.8, volume: 10 })
})

test('quarters and years are built from monthly klines', () => {
  assert.equal(BINANCE_TF['1D'], '1d')
  assert.equal(BINANCE_TF['3M'], '1M')
})
