import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { Candle } from '../types.ts'
import type { Daily } from './asof.ts'
import { BOOK_GIVE_UP, basisKey, bookSummary, canGiveUp, expectedEnd, FUNDAMENTALS_KEY, givesUpAll, horizonsOf, parseBookEntry, parseBookSettlement, settleBook, type BookEntry, type BookSettlement } from './book.ts'

const DAY = 86400
const FRI = Date.UTC(2026, 0, 2) / 1000 // Friday 2026-01-02
const candle = (time: number, close: number): Candle => ({ time, open: close, high: close, low: close, close, volume: 1 })
/** Weekday bars from FRI on, `n` of them; close of bar i is `close(i)`. */
const weekdays = (n: number, close: (i: number) => number): Candle[] => {
  const out: Candle[] = []
  for (let t = FRI; out.length < n; t += DAY) {
    const wd = new Date(t * 1000).getUTCDay()
    if (wd !== 0 && wd !== 6) out.push(candle(t, close(out.length)))
  }
  return out
}
const daily = (candles: Candle[], source = 'Yahoo', symbol = 'AAPL'): Daily => ({ symbol, candles, currency: 'USD', timeZone: 'UTC', source })

const entry = (over: Partial<BookEntry> = {}): BookEntry => ({
  id: '2026-01-03_1',
  book: 'live',
  symbol: 'AAPL',
  asOf: FRI + DAY,
  decidedAt: (FRI + DAY + 3600) * 1000,
  baseTime: FRI,
  timeZone: 'UTC',
  rating: 'Buy',
  draft: null,
  horizon: 'SHORT',
  reason: 'Strong trend.',
  provider: 'anthropic',
  model: 'claude-x',
  source: 'Yahoo',
  bench: 'SPY',
  benchSource: 'Yahoo',
  basis: { methods: ['technical', 'rating'], parts: ['candles', 'benchmark'], version: 1 },
  appVersion: '0.9.0',
  ...over
})
const NOW = FRI + 60 * DAY

test('entry is the first close after the decision', () => {
  // Decision on Saturday, last finished bar Friday: Monday's close is the first one could have traded at.
  const s = settleBook(entry(), 5, daily(weekdays(30, (i) => 100 + i)), daily(weekdays(30, (i) => 200 + i), 'Yahoo', 'SPY'), NOW)
  assert.ok(typeof s === 'object')
  assert.equal(s.entryTime, FRI + 3 * DAY)
  assert.equal(s.entry, 101)
})

test('5 and 20 bars on', () => {
  const value = daily(weekdays(30, (i) => 100 + 2 * i))
  const bench = daily(weekdays(30, (i) => 200 + i), 'Yahoo', 'SPY')
  const s5 = settleBook(entry(), 5, value, bench, NOW) as BookSettlement
  assert.equal(s5.id, '2026-01-03_1')
  assert.equal(s5.h, 5)
  assert.equal(s5.exitTime, FRI + 10 * DAY) // Monday a week later
  assert.equal(s5.exit, 112)
  assert.ok(Math.abs(s5.ret - (112 / 102 - 1) * 100) < 1e-9)
  assert.ok(Math.abs(s5.benchRet! - (206 / 201 - 1) * 100) < 1e-9)
  assert.ok(Math.abs(s5.excess! - (s5.ret - s5.benchRet!)) < 1e-9)
  const s20 = settleBook(entry(), 20, value, bench, NOW) as BookSettlement
  assert.equal(s20.exitTime, FRI + 31 * DAY) // four weeks after the entry Monday
  assert.equal(s20.exit, 142)
  assert.ok(Math.abs(s20.ret - (142 / 102 - 1) * 100) < 1e-9)
  // Exit bar not there yet: pending, not an error.
  assert.equal(settleBook(entry(), 20, daily(weekdays(21, (i) => 100 + i)), bench, FRI + 30 * DAY), 'pending')
})

test('without index the excess stays empty', () => {
  const s = settleBook(entry({ bench: null, benchSource: null }), 5, daily(weekdays(30, (i) => 100 + i)), null, NOW) as BookSettlement
  assert.equal(s.benchRet, null)
  assert.equal(s.excess, null)
  assert.ok(s.ret > 0)
})

test('crypto counts calendar days', () => {
  const coins = (n: number, close: (i: number) => number): Candle[] => Array.from({ length: n }, (_, i) => candle(FRI + i * DAY, close(i)))
  const e = entry({ symbol: 'ETHUSDT', bench: 'BTCUSDT', source: 'Binance', benchSource: 'Binance' })
  const s = settleBook(e, 5, daily(coins(30, (i) => 10 + i), 'Binance', 'ETHUSDT'), daily(coins(30, (i) => 50 + i), 'Binance', 'BTCUSDT'), NOW) as BookSettlement
  assert.equal(s.entryTime, FRI + DAY) // Saturday
  assert.equal(s.exitTime - s.entryTime, 5 * DAY)
})

test('missing index day takes the day before', () => {
  const value = daily(weekdays(30, (i) => 100 + i))
  const exit = FRI + 10 * DAY // Monday 2026-01-12
  const bench = weekdays(30, (i) => 200 + i)
  // Friday is three calendar days back over the weekend: still close enough.
  const s = settleBook(entry(), 5, value, daily(bench.filter((c) => c.time !== exit), 'Yahoo', 'SPY'), NOW) as BookSettlement
  assert.ok(Math.abs(s.benchRet! - (205 / 201 - 1) * 100) < 1e-9)
  // Across a month end: 20 bars on is Monday 2026-02-02, Friday 2026-01-30 is the day before.
  const feb2 = FRI + 31 * DAY
  const s20 = settleBook(entry(), 20, value, daily(bench.filter((c) => c.time !== feb2), 'Yahoo', 'SPY'), NOW) as BookSettlement
  assert.ok(Math.abs(s20.benchRet! - (220 / 201 - 1) * 100) < 1e-9)
  // Monday, Friday and Thursday missing: Wednesday is five days back, too far.
  const gone = new Set([exit, exit - 3 * DAY, exit - 4 * DAY])
  const far = settleBook(entry(), 5, value, daily(bench.filter((c) => !gone.has(c.time)), 'Yahoo', 'SPY'), NOW) as BookSettlement
  assert.equal(far.benchRet, null)
  assert.equal(far.excess, null)
  // Index not loaded up to the exit day yet: wait instead of taking an old close.
  assert.equal(settleBook(entry(), 5, value, daily(bench.filter((c) => c.time < exit), 'Yahoo', 'SPY'), FRI + 11 * DAY), 'pending')
})

test('a broken close never settles', () => {
  const late = FRI + (5 * 7 / 5 + 10) * DAY + BOOK_GIVE_UP + 1
  const bench = daily(weekdays(30, (i) => 200 + i), 'Yahoo', 'SPY')
  for (const bad of [0, -1, NaN, Infinity]) {
    // Entry bar (Monday) broken: wait, then give up.
    const value = daily(weekdays(30, (i) => (i === 1 ? bad : 100 + i)))
    assert.equal(settleBook(entry(), 5, value, bench, NOW), 'pending')
    assert.equal(settleBook(entry(), 5, value, bench, late), 'unsettleable')
    // Index exit bar broken: no index return, the value still settles.
    const ok = daily(weekdays(30, (i) => 100 + i))
    const s = settleBook(entry(), 5, ok, daily(weekdays(30, (i) => (i === 6 ? bad : 200 + i)), 'Yahoo', 'SPY'), NOW) as BookSettlement
    assert.equal(s.benchRet, null)
    assert.equal(s.excess, null)
    assert.ok(Number.isFinite(s.ret))
  }
})

test('other source stays pending, then gives up', () => {
  const value = daily(weekdays(30, (i) => 100 + i), 'Alpaca')
  const bench = daily(weekdays(30, (i) => 200 + i), 'Yahoo', 'SPY')
  assert.equal(settleBook(entry(), 5, value, bench, NOW), 'pending')
  const late = FRI + (5 * 7 / 5 + 10) * DAY + BOOK_GIVE_UP + 1
  assert.equal(settleBook(entry(), 5, value, bench, late), 'unsettleable')
  // The index from another source waits too; a missing index as well.
  const ok = daily(weekdays(30, (i) => 100 + i))
  assert.equal(settleBook(entry(), 5, ok, daily(bench.candles, 'Alpaca', 'SPY'), NOW), 'pending')
  assert.equal(settleBook(entry(), 5, ok, null, NOW), 'pending')
  assert.equal(settleBook(entry(), 5, ok, null, late), 'unsettleable')
  // Missing bars give up the same way.
  assert.equal(settleBook(entry(), 5, daily(weekdays(3, (i) => 100 + i)), bench, late), 'unsettleable')
})

test('a history that starts after the decision day waits, then gives up', () => {
  // No bar on or before the decision day: the base bar is unknown, so nothing settles against Monday's bar.
  const value = daily(weekdays(30, (i) => 100 + i).slice(1))
  const bench = daily(weekdays(30, (i) => 200 + i).slice(1), 'Yahoo', 'SPY')
  assert.equal(settleBook(entry(), 5, value, bench, NOW), 'pending')
  const late = FRI + (5 * 7 / 5 + 10) * DAY + BOOK_GIVE_UP + 1
  assert.equal(settleBook(entry(), 5, value, bench, late), 'unsettleable')
})

test('giving up by hand once one open horizon is past its expected end', () => {
  const e = entry()
  const end5 = FRI + (5 * 7 / 5 + 10) * DAY
  const end20 = FRI + (20 * 7 / 5 + 10) * DAY
  assert.equal(expectedEnd(e, 5), end5)
  assert.equal(expectedEnd(e, 20), end20)
  assert.equal(expectedEnd(e, 60), FRI + (84 + 10) * DAY)
  assert.equal(expectedEnd(e, 120), FRI + (168 + 10) * DAY)
  assert.equal(canGiveUp(e, [5, 20], end5), false)
  // 5 days due, 20 still running: only the 5 would be given up.
  assert.equal(canGiveUp(e, [5, 20], end5 + 1), true)
  assert.equal(canGiveUp(e, [5], end5 + 1), true)
  assert.equal(canGiveUp(e, [20], end5 + 1), false)
  assert.equal(canGiveUp(e, [60, 120], end20 + 1), false)
  assert.equal(canGiveUp(e, [5, 20], end20 + 1), true)
  assert.equal(canGiveUp(e, [], end20 + 1), false)
  // The confirm text says whether a give-up drops every open horizon or only the expired ones.
  assert.equal(givesUpAll(e, [5, 20], end5 + 1), false)
  assert.equal(givesUpAll(e, [20], end20 + 1), true)
  assert.equal(givesUpAll(e, [5, 20], end20 + 1), true)
  assert.equal(givesUpAll(e, [20, 60, 120], end20 + 1), false)
})

const FUND = { methods: ['technical' as const, 'risk' as const, 'scenarios' as const], parts: ['candles', 'sec-balance', 'fundamentals'], version: 2 as const }

test('horizonsOf: 5 and 20, with company data also 60 and 120', () => {
  assert.deepEqual(horizonsOf(entry()), [5, 20])
  assert.deepEqual(horizonsOf(entry({ basis: FUND })), [5, 20, 60, 120])
  // Version 1 ratings meant something else: company data or not, they stay plain v1 entries.
  assert.deepEqual(horizonsOf(entry({ basis: { ...FUND, version: 1 } })), [5, 20])
})

test('60 and 120 bars on', () => {
  const value = daily(weekdays(130, (i) => 100 + 2 * i))
  const bench = daily(weekdays(130, (i) => 200 + i), 'Yahoo', 'SPY')
  const e = entry({ basis: FUND })
  const s60 = settleBook(e, 60, value, bench, NOW) as BookSettlement
  assert.equal(s60.h, 60)
  assert.equal(s60.entry, 102)
  assert.equal(s60.exit, 100 + 2 * 61)
  assert.ok(Math.abs(s60.excess! - ((222 / 102 - 1) * 100 - (261 / 201 - 1) * 100)) < 1e-9)
  const s120 = settleBook(e, 120, value, bench, NOW) as BookSettlement
  assert.equal(s120.exit, 100 + 2 * 121)
  assert.equal(settleBook(e, 120, daily(weekdays(121, (i) => 100 + i)), bench, NOW), 'pending')
})

test('basisKey: company data is one group, everything else as before', () => {
  assert.equal(FUNDAMENTALS_KEY, 'fundamentals|v2')
  assert.equal(basisKey(FUND), FUNDAMENTALS_KEY)
  assert.equal(basisKey({ ...FUND, parts: ['fundamentals', 'sec-valuation', 'benchmark'] }), FUNDAMENTALS_KEY)
  assert.equal(basisKey(entry().basis), 'technical+rating|benchmark,candles|v1')
  assert.equal(basisKey({ ...FUND, version: 1 }), 'technical+risk+scenarios|candles,fundamentals,sec-balance|v1')
})

test('summary counts 60 and 120 days for the company data group', () => {
  const entries = [entry({ id: '2026-01-03_1', basis: FUND }), entry({ id: '2026-01-03_2' })]
  const st = (id: string, h: 5 | 20 | 60 | 120, ret: number, benchRet: number | null): BookSettlement => ({
    id, h, entryTime: 0, entry: 1, exitTime: 1, exit: 1, ret, benchRet, excess: benchRet === null ? null : ret - benchRet
  })
  const rows = bookSummary(entries, [
    st('2026-01-03_1', 5, 4, 1),
    st('2026-01-03_1', 20, 10, 4),
    st('2026-01-03_1', 60, 12, 2), // excess 10
    st('2026-01-03_1', 120, 30, 10), // excess 20
    st('2026-01-03_2', 20, 1, 0)
  ])
  assert.deepEqual(rows.find((r) => r.basis === FUNDAMENTALS_KEY), {
    basis: FUNDAMENTALS_KEY, rating: 'Buy', n5: 1, excess5: 3, n20: 1, excess20: 6, n60: 1, excess60: 10, n120: 1, excess120: 20, abs20: 0, nAbs20: 0
  })
  const plain = rows.find((r) => r.basis !== FUNDAMENTALS_KEY)!
  assert.deepEqual([plain.n20, plain.n60, plain.excess60, plain.n120, plain.excess120], [1, 0, 0, 0, 0])
})

test('summary groups by basis and rating', () => {
  const other = { methods: ['technical' as const], parts: ['candles'], version: 1 as const }
  const entries = [
    entry({ id: '2026-01-03_1', rating: 'Buy' }),
    entry({ id: '2026-01-03_2', rating: 'Buy', basis: { methods: ['rating', 'technical'], parts: ['benchmark', 'candles'], version: 1 } }),
    entry({ id: '2026-01-03_3', rating: 'Sell' }),
    entry({ id: '2026-01-03_4', rating: 'Buy', basis: other }),
    entry({ id: '2026-01-03_5', rating: 'Buy', bench: null, benchSource: null })
  ]
  const st = (id: string, h: 5 | 20, ret: number, benchRet: number | null): BookSettlement => ({
    id, h, entryTime: 0, entry: 1, exitTime: 1, exit: 1, ret, benchRet, excess: benchRet === null ? null : ret - benchRet
  })
  const settled = [
    st('2026-01-03_1', 5, 4, 1), // excess 3
    st('2026-01-03_2', 5, 2, 1), // excess 1
    st('2026-01-03_1', 20, 10, 4), // excess 6
    st('2026-01-03_3', 5, -2, 1), // excess -3
    st('2026-01-03_4', 5, 7, 2), // excess 5
    st('2026-01-03_5', 5, 9, null), // no index, no 20 days: counts nowhere
    st('2026-01-03_5', 20, 8, null), // no index: only abs20
    st('9999-01-01_1', 5, 99, 0) // no entry
  ]
  const rows = bookSummary(entries, settled)
  const main = 'technical+rating|benchmark,candles|v1'
  assert.deepEqual(rows.map((r) => [r.basis, r.rating]), [
    [main, 'Buy'],
    [main, 'Sell'],
    ['technical|candles|v1', 'Buy']
  ])
  const none = { n60: 0, excess60: 0, n120: 0, excess120: 0 }
  assert.deepEqual(rows[0], { basis: main, rating: 'Buy', n5: 2, excess5: 2, n20: 1, excess20: 6, ...none, abs20: 8, nAbs20: 1 })
  assert.deepEqual(rows[1], { basis: main, rating: 'Sell', n5: 1, excess5: -3, n20: 0, excess20: 0, ...none, abs20: 0, nAbs20: 0 })
  assert.equal(rows[2].excess5, 5)
  // The entry's own parts keep their order.
  assert.deepEqual(entries[0].basis.parts, ['candles', 'benchmark'])
})

test('parseBookEntry refuses NaN and unknown ratings', () => {
  const ok = parseBookEntry({ ...entry(), extra: 'x' })
  assert.deepEqual(ok, entry())
  assert.ok(!('extra' in ok!))
  assert.equal(parseBookEntry({ ...entry(), asOf: NaN }), null)
  assert.equal(parseBookEntry({ ...entry(), rating: 'Kaufen' }), null)
  assert.equal(parseBookEntry({ ...entry(), draft: 'Strong Buy' }), null)
  assert.equal(parseBookEntry({ ...entry(), horizon: 'SOON' }), null)
  assert.equal(parseBookEntry({ ...entry(), provider: 'evil' }), null)
  assert.equal(parseBookEntry({ ...entry(), book: 'other' }), null)
  assert.equal(parseBookEntry({ ...entry(), id: '../x' }), null)
  assert.equal(parseBookEntry({ ...entry(), symbol: 'aapl' }), null)
  assert.equal(parseBookEntry({ ...entry(), timeZone: 'Mars/Base' }), null)
  assert.equal(parseBookEntry({ ...entry(), reason: 'x'.repeat(441) }), null)
  assert.equal(parseBookEntry({ ...entry(), basis: { methods: ['magic'], parts: [], version: 1 } }), null)
  assert.equal(parseBookEntry({ ...entry(), basis: { methods: ['risk'], parts: [], version: 3 } }), null)
  assert.equal(parseBookEntry({ ...entry(), bench: 'spy' }), null)
  assert.equal(parseBookEntry({ ...entry(), bench: 'SPY', benchSource: null }), null)
  assert.equal(parseBookEntry({ ...entry(), bench: null, benchSource: 'Yahoo' }), null)
  assert.equal(parseBookEntry({ ...entry(), basis: { methods: ['risk', 'risk'], parts: [], version: 1 } }), null)
  assert.equal(parseBookEntry(null), null)
  assert.ok(parseBookEntry({ ...entry(), draft: 'Hold', horizon: null, bench: null, benchSource: null }))
})

test('parseBookSettlement checks numbers', () => {
  const s: BookSettlement = { id: 'x', h: 5, entryTime: 10, entry: 100, exitTime: 20, exit: 110, ret: 10, benchRet: 2, excess: 8 }
  assert.deepEqual(parseBookSettlement({ ...s, more: 1 }, '2026-01-03_1'), { ...s, id: '2026-01-03_1' })
  assert.ok(parseBookSettlement({ ...s, benchRet: null, excess: null }, 'a'))
  assert.equal(parseBookSettlement({ ...s, h: 10 }, 'a'), null)
  assert.equal(parseBookSettlement({ ...s, h: 30 }, 'a'), null)
  assert.equal(parseBookSettlement({ ...s, h: '60' }, 'a'), null)
  for (const h of [60, 120]) assert.equal(parseBookSettlement({ ...s, h }, 'a')?.h, h)
  assert.equal(parseBookSettlement({ ...s, ret: Infinity }, 'a'), null)
  assert.equal(parseBookSettlement({ ...s, entry: 0 }, 'a'), null)
  assert.equal(parseBookSettlement({ ...s, excess: null }, 'a'), null)
  assert.equal(parseBookSettlement(undefined, 'a'), null)
})

test('parseBookEntry keeps version 1 and 2, refuses 3', () => {
  for (const version of [1, 2]) assert.equal(parseBookEntry({ ...entry(), basis: { methods: ['risk'], parts: [], version } })?.basis.version, version)
  assert.equal(parseBookEntry({ ...entry(), basis: { methods: ['risk'], parts: [], version: 3 } }), null)
})

test('an entry with the rates part (stage 2-3a) passes the check unchanged; old riskFree entries too', () => {
  for (const parts of [['candles', 'benchmark', 'rates'], ['candles', 'benchmark', 'riskFree']]) {
    const e = entry({ basis: { methods: ['technical', 'risk', 'scenarios'], parts, version: 2 } })
    assert.deepEqual(parseBookEntry(structuredClone(e)), e)
  }
})

test('parseBookEntry refuses a cut-off more than a day after the decision', () => {
  const { decidedAt } = entry()
  const after = (sec: number) => parseBookEntry({ ...entry(), asOf: decidedAt / 1000 + sec })
  assert.ok(after(DAY))
  assert.equal(after(DAY + 1), null)
  // No date at all: a later asOfDay would throw and cost a paid run its lessons.
  assert.equal(parseBookEntry({ ...entry(), asOf: 1e300 }), null)
  // A replay's cut-off lies long before.
  assert.ok(after(-3 * 365 * DAY))
})

test('parseBookEntry refuses times after 2100: no date function takes them, and every later rating of the value would fail', () => {
  const far = 253_500_000_000 // the year 10003
  assert.equal(parseBookEntry({ ...entry(), asOf: far, decidedAt: far * 1000, baseTime: far }), null)
  assert.equal(parseBookEntry({ ...entry(), baseTime: far }), null)
  assert.equal(parseBookEntry({ ...entry(), decidedAt: 1e300 }), null)
  // A clock set wrong by some years keeps its own entries.
  const wrong = Date.UTC(2060, 0, 1) / 1000
  assert.ok(parseBookEntry({ ...entry(), asOf: wrong, decidedAt: wrong * 1000, baseTime: wrong }))
})

test('an entry from before Finnhub\'s days were read at the exchange still counts from the same day', () => {
  const NY = 'America/New_York'
  const at = (candles: Candle[]) => ({ ...daily(candles.map((c) => ({ ...c, time: c.time + 5 * 3600 })), 'Finnhub'), timeZone: NY })
  const value = at(weekdays(30, (i) => 100 + i))
  const old = settleBook(entry({ timeZone: NY, source: 'Finnhub', bench: null, benchSource: null }), 5, value, null, NOW) as BookSettlement
  const now = settleBook(entry({ timeZone: NY, source: 'Finnhub', bench: null, benchSource: null, baseTime: FRI + 5 * 3600 }), 5, value, null, NOW) as BookSettlement
  assert.deepEqual([old.entry, now.entry], [101, 101])
})
