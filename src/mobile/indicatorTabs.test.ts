import { test } from 'node:test'
import assert from 'node:assert/strict'
import { rowsOf, type IndicatorName } from './indicatorTabs.ts'

const names: IndicatorName[] = ['sma', 'ema', 'rsi', 'macd', 'patterns']
const below = (n: IndicatorName) => n === 'rsi' || n === 'macd'
const rows = (tab: Parameters<typeof rowsOf>[0], on: IndicatorName[] = [], kept: IndicatorName[] = []) => rowsOf(tab, names, below, (n) => on.includes(n), new Set(kept))

test('every indicator is in "all" and in exactly one of the groups', () => {
  assert.deepEqual(rows('all'), names)
  assert.deepEqual([...rows('chart'), ...rows('below'), ...rows('patterns')], names)
})

test('"on" shows what is on across the groups, patterns too, and keeps what was just switched off', () => {
  assert.deepEqual(rows('on', ['macd', 'sma', 'patterns']), ['sma', 'macd', 'patterns'])
  assert.deepEqual(rows('on', ['macd'], ['sma', 'macd', 'patterns']), ['sma', 'macd', 'patterns'])
  assert.deepEqual(rows('on'), [])
})
