import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createPace, pollGroups } from './pollPace.ts'

const symbols = (n: number, suffix = '') => Array.from({ length: n }, (_, i) => `S${i}${suffix}`)

test('Yahoo is asked about one value a second at most: a long list is polled more slowly, a short one as before', () => {
  assert.deepEqual(pollGroups(symbols(10), 15_000, 'yahoo', false), [{ list: symbols(10), ms: 15_000 }])
  assert.deepEqual(pollGroups(symbols(100), 15_000, 'yahoo', false), [{ list: symbols(100), ms: 100_000 }])
  // A slower pace asked for stays.
  assert.deepEqual(pollGroups(symbols(30), 60_000, 'yahoo', false), [{ list: symbols(30), ms: 60_000 }])
})

test('with Alpaca and the Yahoo extra, the values Alpaca lacks get their own slower group; Alpaca keeps its pace', () => {
  const us = ['AAPL', 'MSFT']
  const other = symbols(20, '.DE')
  assert.deepEqual(pollGroups([...us, ...other], 5_000, 'alpaca', true), [
    { list: us, ms: 5_000 },
    { list: other, ms: 20_000 }
  ])
  // Without the extra everything goes to Alpaca, as before.
  assert.deepEqual(pollGroups([...us, ...other], 5_000, 'alpaca', false), [{ list: [...us, ...other], ms: 5_000 }])
  assert.deepEqual(pollGroups([], 5_000, 'alpaca', true), [])
})

test('a long Yahoo list is asked in portions of 100, half a minute apart, not all at once', () => {
  const list = symbols(250)
  assert.deepEqual(pollGroups(list, 15_000, 'yahoo', false), [
    { list: list.slice(0, 100), ms: 250_000 },
    { list: list.slice(100, 200), ms: 250_000, wait: 30_000 },
    { list: list.slice(200), ms: 250_000, wait: 60_000 }
  ])
  // Alpaca takes them in one request.
  assert.equal(pollGroups(list, 5_000, 'alpaca', false).length, 1)
})

test('name lookups: the first 30 at once, then one a second; a quiet time gives the head start back', () => {
  const wait = createPace(30, 1_000)
  const at = (now: number, n: number) => Array.from({ length: n }, () => wait(now))
  assert.deepEqual(at(0, 33), [...Array(30).fill(0), 1_000, 2_000, 3_000])
  // Asked again while the queue still runs: behind it, not beside it.
  assert.deepEqual(at(1_000, 1), [3_000])
  assert.deepEqual(at(100_000, 31), [...Array(30).fill(0), 1_000])
})
