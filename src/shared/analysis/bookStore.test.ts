import test from 'node:test'
import assert from 'node:assert/strict'
import { bookOn, phoneLines, type BookIo } from './bookStore.ts'
import type { BookEntry } from './book.ts'

function entry(k: number, over: Partial<BookEntry> = {}): BookEntry {
  return {
    id: `2026-11-0${k}_${k}`, book: 'test', symbol: 'AAPL', asOf: 1000 + k, decidedAt: 2000 + k, baseTime: 1000 + k,
    timeZone: 'America/New_York', rating: 'Buy', draft: null, horizon: 'MEDIUM', reason: 'because', provider: 'anthropic',
    model: 'm', source: 'yahoo', bench: null, benchSource: null,
    basis: { methods: ['technical'], parts: ['a'], version: 1 }, appVersion: '0.4.0', ...over
  }
}
const memory = (text = '') => {
  const appended: string[] = []
  const io: BookIo = { read: async () => text, append: async (t) => void appended.push(t) }
  return { io, appended }
}

test('bookOn reads the text of the io and appends one line per add', async () => {
  const { io, appended } = memory(JSON.stringify({ entry: entry(1) }) + '\n')
  const b = bookOn(io)
  assert.deepEqual((await b.read()).entries.map((e) => e.id), [entry(1).id])
  assert.equal(await b.add(entry(2)), true)
  assert.equal(appended.length, 1)
  assert.equal(appended[0], JSON.stringify({ entry: entry(2) }) + '\n')
})

test('bookOn starts on a fresh line after a torn last line', async () => {
  const { io, appended } = memory(JSON.stringify({ entry: entry(1) }))
  await bookOn(io).add(entry(2))
  assert.equal(appended[0][0], '\n')
})

test('phoneLines keeps only own-kind entries and manual give-ups', () => {
  const keep = JSON.stringify({ entry: entry(1) })
  const manual = JSON.stringify({ dropped: entry(1).id, h: 5, manual: true })
  const text = [
    keep,
    JSON.stringify({ settled: entry(1).id, s: { id: entry(1).id, h: 5, entryTime: 1, entry: 100, exitTime: 2, exit: 101, ret: 1, benchRet: null, excess: null } }),
    JSON.stringify({ lesson: entry(1).id, text: 'x', model: 'm', writtenAt: 1 }),
    JSON.stringify({ dropped: entry(1).id, h: 20 }),
    JSON.stringify({ entry: entry(2, { book: 'live' }) }),
    JSON.stringify({ entry: entry(3, { reason: 'x'.repeat(5000) }) }),
    JSON.stringify({ dropped: entry(1).id, h: 5, manual: true, pad: 'x'.repeat(5000) }),
    'nonsense',
    manual
  ].join('\n')
  assert.equal(phoneLines(text, 'test'), keep + '\n' + manual + '\n')
  assert.equal(phoneLines('', 'test'), '')
})

const FUND = { methods: ['technical' as const, 'risk' as const, 'scenarios' as const], parts: ['fundamentals', 'sec-balance'], version: 2 as const }
const sett = (id: string, h: 5 | 20 | 60 | 120) => ({ id, h, entryTime: 1, entry: 100, exitTime: 2, exit: 101, ret: 1, benchRet: null, excess: null })
const DAY = 86400

test('due keeps an entry with company data while 60 or 120 is open; 60 for a plain entry is ignored', async () => {
  const fund = entry(1, { basis: FUND })
  const plain = entry(2)
  const { io, appended } = memory(JSON.stringify({ entry: fund }) + '\n' + JSON.stringify({ entry: plain }) + '\n')
  const b = bookOn(io)
  for (const h of [5, 20] as const) for (const e of [fund, plain]) await b.settle(e.id, h, sett(e.id, h))
  assert.deepEqual((await b.due()).map((e) => e.id), [fund.id])
  await b.settle(plain.id, 60, sett(plain.id, 60))
  await b.settle(plain.id, 120, 'unsettleable')
  assert.equal(appended.length, 4)
  await b.settle(fund.id, 60, sett(fund.id, 60))
  assert.deepEqual((await b.due()).map((e) => e.id), [fund.id])
  await b.settle(fund.id, 120, 'unsettleable')
  assert.deepEqual(await b.due(), [])
  const r = await b.read()
  assert.deepEqual(r.settled.filter((s) => s.id === fund.id).map((s) => s.h), [5, 20, 60])
  assert.deepEqual(r.dropped, [{ id: fund.id, h: 120 }])
})

test('giveUp drops only the expired open horizons, by hand', async () => {
  const fund = entry(1, { basis: FUND })
  const { io, appended } = memory(JSON.stringify({ entry: fund }) + '\n')
  const b = bookOn(io)
  // Past the expected end of 5 and 20 (+38 days), not of 60 (+94 days).
  const now = fund.baseTime + 40 * DAY
  assert.equal(await b.giveUp(fund.id, fund.baseTime + 17 * DAY), false)
  assert.equal(appended.length, 0)
  assert.equal(await b.giveUp(fund.id, now), true)
  assert.deepEqual((await b.read()).dropped, [{ id: fund.id, h: 5, manual: true }, { id: fund.id, h: 20, manual: true }])
  assert.equal(await b.giveUp(fund.id, now), false)
  assert.deepEqual((await b.due()).map((e) => e.id), [fund.id])
  assert.equal(await b.giveUp(fund.id, fund.baseTime + 200 * DAY), true)
  assert.deepEqual((await b.read()).dropped.map((d) => d.h), [5, 20, 60, 120])
  assert.equal(await b.giveUp('2026-11-09_9', now), false)
})

test('merge takes 60 and 120 lines of an entry with company data, not of a plain one', async () => {
  const fund = entry(1, { basis: FUND })
  const plain = entry(2)
  const text = [
    JSON.stringify({ entry: fund }),
    JSON.stringify({ entry: plain }),
    JSON.stringify({ settled: fund.id, s: sett(fund.id, 60) }),
    JSON.stringify({ dropped: fund.id, h: 120, manual: true }),
    JSON.stringify({ settled: plain.id, s: sett(plain.id, 60) }),
    JSON.stringify({ dropped: plain.id, h: 120 }),
    JSON.stringify({ dropped: fund.id, h: 30 })
  ].join('\n')
  const b = bookOn(memory().io)
  assert.equal(await b.merge(text, 'test'), 4)
  const r = await b.read()
  assert.deepEqual(r.settled.map((s) => [s.id, s.h]), [[fund.id, 60]])
  assert.deepEqual(r.dropped, [{ id: fund.id, h: 120, manual: true }])
  // A file line that does not fit its entry is skipped on load too.
  const loaded = await bookOn(memory(text).io).read()
  assert.deepEqual(loaded.settled.map((s) => [s.id, s.h]), [[fund.id, 60]])
})

test('merge with a time takes a manual give-up only past its expected end', async () => {
  const fund = entry(1, { basis: FUND })
  const lines = [60, 120].map((h) => JSON.stringify({ dropped: fund.id, h, manual: true }))
  const b = bookOn(memory(JSON.stringify({ entry: fund }) + '\n').io)
  // +100 days: 60 is past its expected end (+94 days), 120 (+178 days) is not.
  assert.equal(await b.merge(lines.join('\n'), 'test', fund.baseTime + 100 * DAY), 1)
  assert.deepEqual((await b.read()).dropped, [{ id: fund.id, h: 60, manual: true }])
})

test('phoneLines keeps manual give-ups of 60 and 120 days', () => {
  const lines = [60, 120].map((h) => JSON.stringify({ dropped: entry(1).id, h, manual: true }))
  assert.equal(phoneLines([...lines, JSON.stringify({ dropped: entry(1).id, h: 30, manual: true })].join('\n'), 'test'), lines.join('\n') + '\n')
})

test('phoneLines keeps at most 2000 lines', () => {
  const lines = Array.from({ length: 2500 }, (_, i) => JSON.stringify({ dropped: `id${i}`, h: 5, manual: true }))
  assert.equal(phoneLines(lines.join('\n'), 'live').split('\n').length, 2001)
})

test('a lesson for an entry with company data needs its 60-day result (or 20 after a 60 give-up)', async () => {
  const f = entry(1, { basis: FUND })
  const lessonLine = (id: string) => JSON.stringify({ lesson: id, text: 'ok', model: 'm', writtenAt: 1 })
  const base = [JSON.stringify({ entry: f }), JSON.stringify({ settled: f.id, s: sett(f.id, 20) })]
  const b = bookOn(memory(base.join('\n')).io)
  await b.addLesson(f.id, 'Lehre', 'm', 1)
  assert.deepEqual((await b.read()).lessons, {})
  await b.settle(f.id, 60, sett(f.id, 60))
  await b.addLesson(f.id, 'Lehre', 'm', 1)
  assert.equal((await b.read()).lessons[f.id].text, 'Lehre')
  // 60 given up: the 20-day result counts.
  const g = bookOn(memory([...base, JSON.stringify({ dropped: f.id, h: 60 })].join('\n')).io)
  await g.addLesson(f.id, 'Lehre', 'm', 1)
  assert.ok((await g.read()).lessons[f.id])
  // A file with a lesson ahead of its 60-day result drops it on load.
  assert.deepEqual((await bookOn(memory([...base, lessonLine(f.id)].join('\n')).io).read()).lessons, {})
})

test('merge takes a lesson of an entry with company data only with its lesson result', async () => {
  const f = entry(1, { basis: FUND })
  const l = JSON.stringify({ lesson: f.id, text: 'Der Trend hielt.', model: 'm', writtenAt: 1 })
  const e = JSON.stringify({ entry: f })
  const s = (h: 20 | 60) => JSON.stringify({ settled: f.id, s: sett(f.id, h) })
  assert.equal(await bookOn(memory().io).merge([e, s(20), l].join('\n'), 'test'), 2)
  assert.equal(await bookOn(memory().io).merge([e, s(20), s(60), l].join('\n'), 'test'), 4)
  assert.equal(await bookOn(memory().io).merge([e, s(20), JSON.stringify({ dropped: f.id, h: 60 }), l].join('\n'), 'test'), 4)
})
