import test from 'node:test'
import assert from 'node:assert/strict'
import { slotOf } from './archive.ts'
import type { Candle } from './types.ts'
import { aggregate, aggregateMonths, fillGap, logicalToTime, mergeTick, openFrom, pageDue, snapLast, timeToLogical } from './candles.ts'

test('timeToLogical / logicalToTime round-trip inside, between and beyond bars', () => {
  const times = [100, 160, 400, 460] // gap between 160 and 400
  assert.equal(timeToLogical(times, 160, 60), 1)
  assert.equal(timeToLogical(times, 280, 60), 1.5)
  assert.equal(timeToLogical(times, 580, 60), 5)
  // Left of the data by the average spacing (360 s over 3 bars), right of it by the step.
  assert.equal(timeToLogical(times, -20, 60), -1)
  for (const t of [40, 100, 130, 280, 460, 580]) assert.equal(logicalToTime(times, timeToLogical(times, t, 60), 60), t)
})

test('left of the first bar, drawing points keep the bars’ own spacing (nights and weekends), not the nominal step', () => {
  // Two 30-minute bars per "day", one day apart: on average one bar every 43,200 s, not every 1,800 s.
  const day = 86400
  const times = [0, 1800, day, day + 1800, 2 * day, 2 * day + 1800, 3 * day, 3 * day + 1800]
  const spacing = (3 * day + 1800) / 7
  // A point drawn three average bars before the history (e.g. on the 4h chart, whose history reaches further)
  // stays three bars left of it instead of flying off by a factor of 24.
  assert.equal(timeToLogical(times, -3 * spacing, 1800), -3)
  assert.equal(logicalToTime(times, -3, 1800), -3 * spacing)
})

const c = (time: number, o: number, h: number, l: number, cl: number, v = 1) => ({
  time,
  open: o,
  high: h,
  low: l,
  close: cl,
  volume: v
})

test('aggregate groups hourly bars into 4h buckets', () => {
  const out = aggregate([c(0, 1, 2, 0.5, 1.5), c(3600, 1.5, 3, 1, 2), c(14400, 2, 2.5, 1.8, 2.2)], 14400)
  assert.deepEqual(out, [c(0, 1, 3, 0.5, 2, 2), c(14400, 2, 2.5, 1.8, 2.2)])
})

test('aggregate with an offset builds hours from half hours starting at :30', () => {
  const half = [c(1800, 1, 2, 1, 2), c(3600, 2, 4, 2, 3), c(5400, 3, 3, 1, 1)]
  assert.deepEqual(aggregate(half, 3600, 1800), [c(1800, 1, 4, 1, 3, 2), c(5400, 3, 3, 1, 1)])
})

test('mergeTick updates the open bar and opens the next one on the grid', () => {
  const last = c(1000, 10, 11, 9, 10)
  assert.deepEqual(mergeTick(last, 12, 1030, 60), c(1000, 10, 12, 9, 12))
  assert.deepEqual(mergeTick(last, 8, 1200, 60), c(1180, 8, 8, 8, 8, 0))
})

const at = (y: number, m: number, d = 1, h = 0) => Date.UTC(y, m - 1, d, h) / 1000

test('aggregateMonths groups monthly bars into calendar quarters and years', () => {
  const months = [c(at(2025, 11), 1, 2, 1, 2), c(at(2025, 12), 2, 3, 2, 3), c(at(2026, 1), 3, 5, 2, 4), c(at(2026, 2), 4, 4, 1, 1)]
  assert.deepEqual(aggregateMonths(months, 3), [c(at(2025, 10), 1, 3, 1, 3, 2), c(at(2026, 1), 3, 5, 1, 1, 2)])
  assert.deepEqual(aggregateMonths(months, 12), [c(at(2025, 1), 1, 3, 1, 3, 2), c(at(2026, 1), 3, 5, 1, 1, 2)])
})

test('aggregateMonths reads Yahoo bars in the exchange zone (Berlin midnight is 22:00 UTC the day before)', () => {
  const months = [c(at(2026, 3, 31, 22), 1, 2, 1, 2), c(at(2026, 4, 30, 22), 2, 3, 2, 3), c(at(2026, 6, 30, 22), 3, 4, 3, 4)]
  // April and May form Q2 (stamped at midnight Berlin on April 1st), July opens Q3.
  assert.deepEqual(aggregateMonths(months, 3, 'Europe/Berlin'), [
    c(at(2026, 3, 31, 22), 1, 3, 1, 3, 2),
    c(at(2026, 6, 30, 22), 3, 4, 3, 4)
  ])
})

test('mergeTick keeps month-based bars open until the calendar period ends', () => {
  const october = c(at(2026, 10), 10, 11, 9, 10)
  // October 31st is more than 30 days after the 1st but still the same month.
  assert.deepEqual(mergeTick(october, 12, at(2026, 10, 31, 15), 2592000, 1), c(at(2026, 10), 10, 12, 9, 12))
  assert.deepEqual(mergeTick(october, 8, at(2026, 11, 2, 15), 2592000, 1), c(at(2026, 11), 8, 8, 8, 8, 0))
  // A quarter opened in October runs through December.
  assert.equal(mergeTick(october, 8, at(2026, 12, 20), 7776000, 3).time, at(2026, 10))
  assert.equal(mergeTick(october, 8, at(2027, 1, 4), 7776000, 3).time, at(2027, 1))
})

test('drawing points right of the last candle follow the trading calendar, not nights and weekends', async () => {
  const { futureTimes } = await import('./calendar.ts')
  // 15-minute regular-session bars 15:30-21:45 Berlin (13:30-19:45 UTC), Mon 12 to Tue 20 Oct 2026.
  const times: number[] = []
  for (const d of [12, 13, 14, 15, 16, 19, 20]) for (let i = 0; i < 26; i++) times.push(at(2026, 10, d, 13) + 1800 + i * 900)
  const axis = [...times, ...futureTimes(times, 900, 40, 'America/New_York')]
  // Ten bars after the last one is Wednesday 15:45 UTC (the session opens 13:30), not 00:15 at night.
  const wed = at(2026, 10, 21, 15) + 2700
  assert.equal(logicalToTime(axis, times.length - 1 + 10, 900), wed)
  // That time maps back to the same place, and after-hours candles added later (19:45 UTC onward) leave it
  // right of every bar instead of pulling it into the evening.
  assert.equal(timeToLogical(axis, wed, 900), times.length - 1 + 10)
})

test('snapLast puts Yahoo\'s "now" point on the bar grid or into the bar it falls in', () => {
  const bar = (time: number, close: number) => ({ time, open: close, high: close, low: close, close, volume: 5 })
  // 5m bars at 14:05 and 14:10, "now" point at 14:14:30 → folded into 14:10.
  const folded = snapLast([bar(300, 1), bar(600, 2), { ...bar(870, 3), volume: 0 }], 300)
  assert.deepEqual(folded, [bar(300, 1), { ...bar(600, 2), high: 3, close: 3 }])
  // A point past the next grid line moves onto it (14:16:10 → 14:15).
  assert.deepEqual(snapLast([bar(300, 1), bar(970, 2)], 300).map((c) => c.time), [300, 900])
  // Already on the grid: unchanged.
  const on = [bar(300, 1), bar(600, 2)]
  assert.equal(snapLast(on, 300), on)
})

test('mergeTick steps 4h stock bars on the exchange clock across a DST weekend', () => {
  const NY = 'America/New_York'
  // Friday 2026-10-30 13:30 EDT (17:30 UTC); Monday 2026-11-02 9:31 EST (14:31 UTC).
  const last = { time: Date.UTC(2026, 9, 30, 17, 30) / 1000, open: 1, high: 1, low: 1, close: 1, volume: 1 }
  const next = mergeTick(last, 2, Date.UTC(2026, 10, 2, 14, 31) / 1000, 14400, 0, NY)
  assert.equal(next.time, Date.UTC(2026, 10, 2, 14, 30) / 1000)
  // Without a zone (crypto) the grid stays UTC, as before.
  assert.equal(mergeTick(last, 2, last.time + 14400 + 60, 14400).time, last.time + 14400)
})

test('mergeTick opens day bars by the trading date and keeps the time of day of the source', () => {
  const ny = 'America/New_York'
  const bar = (time: number) => ({ time, open: 1, high: 2, low: 1, close: 2, volume: 5 })
  const et = (d: number, h: number, m = 0) => Date.UTC(2026, 10, d, h + 5, m) / 1000 // November: ET = UTC-5
  // Yahoo stamps day bars at the open (09:30 ET): Wednesday's first tick opens Wednesday 09:30, like Yahoo's history.
  assert.equal(mergeTick(bar(et(17, 9, 30)), 3, et(18, 9, 31), 86400, 0, ny).time, et(18, 9, 30))
  // More of Tuesday stays in Tuesday.
  assert.equal(mergeTick(bar(et(17, 9, 30)), 3, et(17, 15, 59), 86400, 0, ny).time, et(17, 9, 30))
  // A live bar stamped with its last quote (Tue 16:00): Wednesday 09:31 is still a new day, not more of Tuesday.
  const late = mergeTick(bar(et(17, 16)), 3, et(18, 9, 31), 86400, 0, ny)
  assert.equal(new Date((late.time - 5 * 3600) * 1000).toISOString().slice(0, 10), '2026-11-18')
  // Friday's bar, Monday's first tick: Monday 09:30, not Sunday.
  assert.equal(mergeTick(bar(et(20, 9, 30)), 3, et(23, 9, 31), 86400, 0, ny).time, et(23, 9, 30))
  // Across the end of daylight saving time (1 Nov 2026) the bar stays at 09:30 local.
  const fri = Date.UTC(2026, 9, 30, 13, 30) / 1000 // 09:30 EDT
  assert.equal(mergeTick(bar(fri), 3, Date.UTC(2026, 10, 2, 14, 31) / 1000, 86400, 0, ny).time, Date.UTC(2026, 10, 2, 14, 30) / 1000)
  // Finnhub labels days at 00:00 UTC (read in UTC), Alpaca at 00:00 ET: both keep their midnight.
  assert.equal(mergeTick(bar(Date.UTC(2026, 10, 17) / 1000), 3, et(18, 9, 31), 86400, 0, 'UTC').time, Date.UTC(2026, 10, 18) / 1000)
  assert.equal(mergeTick(bar(et(17, 0)), 3, et(18, 9, 31), 86400, 0, ny).time, et(18, 0))
})

const bar = (time: number, close = 1, high = close, low = close) => ({ time, open: 1, high, low, close, volume: 1 })

test('fillGap puts the missed bars in even when a live tick already started a bar after the gap', () => {
  // Chart at 300, PC asleep, the first quote after waking makes a bar at 7500 before the newest page arrives.
  const current = [bar(0), bar(300), { time: 7500, open: 5, high: 5, low: 5, close: 5, volume: 1 }]
  const fetched = Array.from({ length: 25 }, (_, i) => bar(300 + i * 300, 2, 9, 0.5))
  const out = fillGap(current, fetched, 300)!
  assert.deepEqual(out.map((c) => c.time), Array.from({ length: 26 }, (_, i) => i * 300))
  // The bar both have: the page knows its whole range, the live tick the latest price.
  assert.deepEqual(out.at(-1), { time: 7500, open: 1, high: 9, low: 0.5, close: 5, volume: 1 })
})

test('fillGap keeps live bars newer than the page and the history before the gap', () => {
  const out = fillGap([bar(0, 7), bar(300), bar(900, 3)], [bar(0, 8), bar(300), bar(600)], 300)!
  assert.deepEqual(out.map((c) => [c.time, c.close]), [[0, 7], [300, 1], [600, 1], [900, 3]])
})

test('fillGap without a bar from the gap on changes nothing', () => {
  assert.equal(fillGap([bar(0), bar(300)], [bar(0)], 300), null)
})

test('fillGap keeps the bar before the gap when the page starts later (a gap longer than one page)', () => {
  const out = fillGap([bar(0), bar(300), bar(9000, 4)], [bar(3000), bar(6000), bar(9000)], 300)!
  assert.deepEqual(out.map((c) => c.time), [0, 300, 3000, 6000, 9000])
})

test('fillGap takes the page close when no tick came since asking (the shared bar is the one from before the sleep)', () => {
  const out = fillGap([bar(0), bar(3600, 10)], [bar(3600, 20, 25, 5)], 0, false)!
  assert.deepEqual(out.at(-1), { time: 3600, open: 1, high: 25, low: 5, close: 20, volume: 1 })
})

test('pageDue: a stock chart asks every five minutes while bars come or its last bar can still grow', () => {
  const min = 60
  const t = (m: number) => 1_000_000 + m * min
  const due = (last: number | undefined, pageEnd: number | undefined, asked: number, now: number, seconds = 300) => pageDue(last, pageEnd, asked * 1000, now * 1000, seconds)
  // The page is complete (asked long after its last bar): only a newer bar is a reason.
  assert.equal(due(t(100), t(0), t(90), t(101)), true)
  assert.equal(due(t(100), t(0), t(97), t(101)), false)
  assert.equal(due(t(0), t(0), t(60), t(600)), false)
  // After the close no new bar comes, but full-market data is 15 minutes late: ask until the last bar is whole, then stop.
  assert.equal(due(t(0), t(0), t(4), t(10)), true)
  assert.equal(due(t(0), t(0), t(20), t(25)), true)
  assert.equal(due(t(0), t(0), t(25), t(30)), false)
  assert.equal(due(t(0), undefined, t(0), t(10)), false) // the first page is still on its way
  assert.equal(due(undefined, t(0), t(0), t(10)), false)
})

test('openFrom: the next page replaces every bar that lacked its late volume, in every bar size', () => {
  for (const seconds of [60, 300, 900, 1800, 3600, 7200, 14400])
    for (let now = 10 * seconds; now < 12 * seconds; now += 30) {
      const pageEnd = Math.floor(now / seconds) * seconds
      for (let bar = pageEnd - 5 * seconds; bar <= pageEnd; bar += seconds)
        if (bar + seconds > now - 15 * 60) assert.ok(bar >= openFrom(pageEnd, seconds), `${seconds} s, bar ${bar}, now ${now}`)
    }
})

test('fillGap on a day chart: one bar a day although Yahoo stamps the running bar with the quote time', () => {
  const at = (day: number, h: number, m = 0) => Date.UTC(2026, 11, day, h, m) / 1000
  const day = (time: number) => slotOf(time, '1D', 'America/New_York')
  const vol = (time: number, volume: number): Candle => ({ ...bar(time), volume })
  // Loaded on Tuesday at 15:00 in New York, asleep until Friday, whose bar a quote opened without volume.
  const shown = [vol(at(7, 14, 30), 9), vol(at(8, 20), 5), { ...bar(at(11, 20), 12), volume: 0 }]
  const page = [vol(at(7, 14, 30), 9), vol(at(8, 14, 30), 10), vol(at(9, 14, 30), 11), vol(at(10, 14, 30), 12), vol(at(11, 15, 10), 3)]
  const out = fillGap(shown, page, 0, true, day)!
  assert.deepEqual(out.map((c) => c.volume), [9, 10, 11, 12, 3])
  // Every bar keeps its time in the chart: a forecast hangs on it, and another stamp would leave an empty place there.
  assert.deepEqual(out.map((c) => c.time), [at(7, 14, 30), at(8, 20), at(9, 14, 30), at(10, 14, 30), at(11, 20)])
  assert.equal(out[4].close, 12)
  // Alpaca's day ends 15 minutes ago: the high seen live since then stays, also when no tick came meanwhile.
  const live = [vol(at(10, 5), 9), { ...bar(at(11, 5), 104, 110, 99), volume: 2 }]
  const late = fillGap(live, [vol(at(10, 5), 9), { ...bar(at(11, 5), 103, 105, 98), volume: 7 }], 0, false, day)!
  assert.deepEqual(late[1], { time: at(11, 5), open: 1, high: 110, low: 98, close: 103, volume: 7 })
  // A page that does not have today yet keeps the bar the quotes opened; days before the page stay too.
  const early = fillGap([vol(at(4, 14, 30), 8), ...shown], page.slice(0, 4), 0, true, day)!
  assert.deepEqual(early.map((c) => c.volume), [8, 9, 10, 11, 12, 0])
})

test('pageDue: a day chart asks within five minutes for a new day, else once an hour', () => {
  const t0 = Date.UTC(2026, 11, 8, 14, 30) / 1000
  const due = (last: number, asked: number, now: number) => pageDue(last, t0, (t0 + asked) * 1000, (t0 + now) * 1000, 86400)
  assert.equal(due(t0, 0, 1800), false)
  assert.equal(due(t0, 0, 3600), true)
  assert.equal(due(t0 + 86400, 86000, 86400), true)
  assert.equal(due(t0, 2 * 86400, 3 * 86400), false) // the weekend: the bar is whole
})
