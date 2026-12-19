import test from 'node:test'
import assert from 'node:assert/strict'
import { bookOn, type BookIo } from '../shared/analysis/bookStore.ts'
import type { BookEntry } from '../shared/analysis/book.ts'
import type { NewAnalysis } from './analysisRun.ts'
import { CLOUD } from '../mobile/aiRoute.ts'
import { checkPhoneBatch, checkPhoneRun, importBatch, noSourceIds, PHONE_PROVIDERS } from './phoneImport.ts'

const run = (id: string, over: Record<string, unknown> = {}) =>
  ({ format: 1, method: 'technical', id, symbols: ['AAPL'], report: 'r', check: { untagged: 0, mismatched: 0 }, sheet: { method: 'technical', lang: 'de', notes: [], facts: [], gaps: [] }, asOf: 1, createdAt: 1, model: 'm', provider: 'anthropic', ...over })

// Unix seconds; decidedAt is in milliseconds, as in runAnalysis.
const BASE = 1_700_000_000
const NOW = (BASE + 1000) * 1000

function entry(k: number, over: Partial<BookEntry> = {}): BookEntry {
  return {
    id: `2026-11-0${k}_${k}`, book: 'test', symbol: 'AAPL', asOf: BASE + k, decidedAt: (BASE + 100 + k) * 1000, baseTime: BASE + k,
    timeZone: 'America/New_York', rating: 'Buy', draft: null, horizon: 'MEDIUM', reason: 'because', provider: 'anthropic',
    model: 'm', source: 'Alpaca', bench: null, benchSource: null,
    basis: { methods: ['technical'], parts: ['a'], version: 1 }, appVersion: '0.4.0', ...over
  }
}

test('checkPhoneRun refuses replay, local providers, the replay book and what checkImported refuses', () => {
  assert.equal(checkPhoneRun(run('2026-01-01_1', { replay: true })), null)
  assert.equal(checkPhoneRun(run('2026-01-01_1', { provider: 'ollama' })), null)
  assert.equal(checkPhoneRun(run('2026-01-01_1', { provider: 'lmstudio' })), null)
  assert.equal(checkPhoneRun(run('2026-01-01_1', { book: 'replay' })), null)
  assert.equal(checkPhoneRun(run('2026-01-01_1', { book: 'other' })), null)
  assert.equal(checkPhoneRun(run('2026-01-01_1', { sheet: { method: 'technical', lang: 'de', notes: [], facts: [] } })), null)
  assert.equal(checkPhoneRun(run('../evil')), null)
  assert.equal(checkPhoneRun(null), null)
})

test('checkPhoneRun takes a Claude run with the test book and a technical run without a book', () => {
  assert.ok(checkPhoneRun(run('2026-01-01_1', { book: 'test' })))
  assert.ok(checkPhoneRun(run('2026-01-01_2', { book: 'live' })))
  assert.ok(checkPhoneRun(run('2026-01-01_3')))
})

test('checkPhoneBatch: at most 10 runs, book texts of live/test up to 2 MB', () => {
  const runs = (n: number) => Array.from({ length: n }, (_, i) => run(`2026-01-01_${i}`))
  assert.ok(checkPhoneBatch({ runs: runs(10), books: { live: '', test: 'x' } }))
  assert.equal(checkPhoneBatch({ runs: runs(11), books: {} }), null)
  assert.equal(checkPhoneBatch({ runs: [], books: { test: 'x'.repeat(2 * 1024 * 1024 + 1) } }), null)
  assert.ok(checkPhoneBatch({ runs: [], books: { test: 'x'.repeat(2 * 1024 * 1024) } }))
  assert.equal(checkPhoneBatch({ runs: [], books: { replay: '' } }), null)
  assert.equal(checkPhoneBatch({ runs: [], books: { test: 5 } }), null)
  assert.equal(checkPhoneBatch({ runs: [], books: [] }), null)
  assert.equal(checkPhoneBatch({ runs: 'x', books: {} }), null)
  assert.equal(checkPhoneBatch(null), null)
})

const memory = (start = '') => {
  let text = start
  const io: BookIo = { read: async () => text, append: async (t) => void (text += t) }
  return { io, text: () => text }
}

/** The rating run that wrote this entry, as runAnalysis saves it (same id, symbol, book and time). */
const ratingOf = (e: BookEntry, over: Record<string, unknown> = {}) =>
  run(e.id, { method: 'rating', sheet: { method: 'rating', lang: 'de', notes: [], facts: [], gaps: [] }, symbols: [e.symbol], book: e.book, createdAt: e.decidedAt, ...over })

/** `onPc`: runs already on the PC before this batch. */
function fakeIo(testBook = '', onPc: unknown[] = []) {
  const saved = new Map<string, NewAnalysis>()
  const files = { live: memory(), test: memory(testBook) }
  const books = { live: bookOn(files.live.io), test: bookOn(files.test.io) }
  return {
    saved,
    files,
    io: {
      saveRun: async (a: NewAnalysis) => (saved.has(a.id) ? false : (saved.set(a.id, a), true)),
      runOf: async (_symbol: string, id: string) => saved.get(id) ?? (onPc as NewAnalysis[]).find((r) => r.id === id) ?? null,
      book: (kind: 'live' | 'test') => books[kind]
    }
  }
}

test('importBatch keeps checked runs and only the entry lines of a book; a repeat adds nothing', async () => {
  const e = entry(1)
  const book = [
    JSON.stringify({ entry: e }),
    JSON.stringify({ settled: e.id, s: { id: e.id, h: 20, entryTime: 1, entry: 100, exitTime: 2, exit: 101, ret: 1, benchRet: null, excess: null } }),
    JSON.stringify({ lesson: e.id, text: 'Eine Lehre aus dem Lauf.', model: 'm', writtenAt: 1 })
  ].join('\n')
  const batch = { runs: [ratingOf(e), run('2026-01-01_2', { replay: true }), { id: 5 }, null], books: { test: book } }
  const { io, saved, files } = fakeIo()
  assert.deepEqual(await importBatch(batch, io, NOW), { kept: [e.id], refused: ['2026-01-01_2'], lines: 1 })
  assert.deepEqual([...saved.keys()], [e.id])
  assert.equal(files.test.text(), JSON.stringify({ entry: e }) + '\n')
  assert.equal(files.live.text(), '')
  assert.deepEqual(await importBatch(batch, io, NOW), { kept: [e.id], refused: ['2026-01-01_2'], lines: 0 })
})

test('importBatch refuses a malformed batch before writing anything', async () => {
  const { io, saved } = fakeIo()
  await assert.rejects(importBatch({ runs: [run('2026-01-01_1')], books: { replay: '' } }, io))
  assert.equal(saved.size, 0)
})

test('importBatch drops phone entries with a local provider, a bar after the decision or a decision in the future', async () => {
  const es = [
    entry(1, { provider: 'ollama' }),
    entry(2, { provider: 'lmstudio' }),
    entry(3, { baseTime: BASE + 200, decidedAt: (BASE + 100) * 1000 }),
    entry(4, { decidedAt: NOW + 2 * 86400 * 1000 }),
    entry(5, { decidedAt: NOW + 3600 * 1000 })
  ]
  const lines = es.map((e) => JSON.stringify({ entry: e }))
  // Each with its matching run on the PC, so only the rule named in the title can drop it.
  const { io, files } = fakeIo('', es.map((e) => ratingOf(e)))
  assert.deepEqual(await importBatch({ runs: [], books: { test: lines.join('\n') } }, io, NOW), { kept: [], refused: [], lines: 1 })
  assert.equal(files.test.text(), lines[4] + '\n')
})

test('importBatch takes a batch without books', async () => {
  const { io, saved } = fakeIo()
  assert.deepEqual(await importBatch({ runs: [run('2026-01-01_1')] }, io, NOW), { kept: ['2026-01-01_1'], refused: [], lines: 0 })
  assert.equal(saved.size, 1)
  await assert.rejects(importBatch({ runs: [], books: 'x' }, io, NOW), /bad-batch/)
})

test('importBatch merges manual give-ups only, skips other-kind entries and never changes a PC entry', async () => {
  const pc = entry(1)
  const manual = JSON.stringify({ dropped: pc.id, h: 5, manual: true })
  const text = [
    JSON.stringify({ entry: { ...pc, rating: 'Sell' } }),
    JSON.stringify({ entry: entry(2, { book: 'live' }) }),
    JSON.stringify({ dropped: pc.id, h: 20 }),
    manual
  ].join('\n')
  const { io, files } = fakeIo(JSON.stringify({ entry: pc }) + '\n')
  // Past the 5-day expected end: a phone give-up counts only then.
  assert.deepEqual(await importBatch({ runs: [], books: { test: text } }, io, (BASE + 20 * 86400) * 1000), { kept: [], refused: [], lines: 1 })
  assert.equal(files.test.text(), JSON.stringify({ entry: pc }) + '\n' + manual + '\n')
  const read = await io.book('test').read()
  assert.equal(read.entries[0].rating, 'Buy')
  assert.deepEqual(read.dropped, [{ id: pc.id, h: 5, manual: true }])
})

test('importBatch takes manual give-ups of 60 and 120 days once they are past their expected end', async () => {
  const pc = entry(1, { basis: { methods: ['technical', 'risk', 'scenarios'], parts: ['fundamentals', 'sec-valuation'], version: 2 } })
  const lines = [5, 60, 120].map((h) => JSON.stringify({ dropped: pc.id, h, manual: true }))
  const { io, files } = fakeIo(JSON.stringify({ entry: pc }) + '\n')
  // Too early for any: nothing is taken.
  assert.equal((await importBatch({ runs: [], books: { test: lines.join('\n') } }, io, NOW)).lines, 0)
  // +100 days: 5 and 60 are past their expected end, 120 is not.
  assert.equal((await importBatch({ runs: [], books: { test: lines.join('\n') } }, io, (pc.baseTime + 100 * 86400) * 1000)).lines, 2)
  assert.equal(files.test.text(), JSON.stringify({ entry: pc }) + '\n' + lines[0] + '\n' + lines[1] + '\n')
  assert.deepEqual((await io.book('test').read()).dropped, [{ id: pc.id, h: 5, manual: true }, { id: pc.id, h: 60, manual: true }])
  // +200 days: 120 too.
  assert.equal((await importBatch({ runs: [], books: { test: lines.join('\n') } }, io, (pc.baseTime + 200 * 86400) * 1000)).lines, 1)
  assert.ok(files.test.text().endsWith(lines[2] + '\n'))
  assert.deepEqual((await io.book('test').read()).dropped.map((d) => d.h), [5, 60, 120])
})

test('noSourceIds: open entries whose source or index source the PC does not use now', () => {
  const pick = (s: string) => (s.endsWith('USDT') ? ['Binance'] : ['Yahoo'])
  const es = [
    entry(1, { source: 'Alpaca' }),
    entry(2, { symbol: 'BTCUSDT', source: 'Binance' }),
    entry(3, { source: 'Yahoo', bench: 'SPY', benchSource: 'Alpaca' }),
    entry(4, { source: 'Yahoo', bench: 'SPY', benchSource: 'Yahoo' }),
    entry(5, { source: 'Alpaca' })
  ]
  assert.deepEqual(noSourceIds(es, (id) => id !== es[4].id, pick), [es[0].id, es[2].id])
  assert.deepEqual(noSourceIds([entry(1)], () => true, () => []), [entry(1).id])
})

test('importBatch takes an entry only when its run is on the PC: sent now, or earlier (a lines-only resend)', async () => {
  const [now, earlier, none] = [entry(1), entry(2), entry(3)]
  const text = [now, earlier, none].map((e) => JSON.stringify({ entry: e })).join('\n')
  const { io, files } = fakeIo('', [ratingOf(earlier)])
  assert.deepEqual(await importBatch({ runs: [ratingOf(now)], books: { test: text } }, io, NOW), { kept: [now.id], refused: [], lines: 2 })
  assert.deepEqual((await io.book('test').read()).entries.map((e) => e.id), [now.id, earlier.id])
  assert.ok(!files.test.text().includes(none.id))
})

test('checkPhoneRun refuses a run made in the future or with a cut-off after it was made; an old cut-off passes', () => {
  const made = NOW - 3600 * 1000
  assert.ok(checkPhoneRun(run('2026-01-01_1', { createdAt: made, asOf: Math.floor(made / 1000) }), NOW))
  assert.ok(checkPhoneRun(run('2026-01-01_2', { createdAt: NOW + 3600 * 1000, asOf: 1 }), NOW))
  assert.equal(checkPhoneRun(run('2026-01-01_3', { createdAt: NOW + 2 * 86400 * 1000, asOf: 1 }), NOW), null)
  assert.equal(checkPhoneRun(run('2026-01-01_4', { createdAt: made, asOf: Math.floor(made / 1000) + 2 * 86400 }), NOW), null)
  // A thesis review keeps its source's cut-off, weeks before the run.
  assert.ok(checkPhoneRun(run('2026-01-01_5', { createdAt: made, asOf: Math.floor(made / 1000) - 30 * 86400 }), NOW))
})

test('the PC takes exactly the providers the phone offers (an allowlist, not "anything but local")', () => {
  assert.deepEqual([...PHONE_PROVIDERS].sort(), [...CLOUD].sort())
})

test('importBatch drops an entry whose run on the PC is not the rating that wrote it', async () => {
  const es = [1, 2, 3, 4, 5].map((k) => entry(k))
  const runs = [
    ratingOf(es[0], { method: 'technical', sheet: { method: 'technical', lang: 'de', notes: [], facts: [], gaps: [] } }),
    ratingOf(es[1], { book: 'live' }),
    ratingOf(es[2], { symbols: ['MSFT'] }),
    ratingOf(es[3], { createdAt: es[3].decidedAt - 86400 * 1000 }),
    ratingOf(es[4])
  ]
  const { io, files } = fakeIo('', runs)
  const text = es.map((e) => JSON.stringify({ entry: e })).join('\n')
  assert.deepEqual(await importBatch({ runs: [], books: { test: text } }, io, NOW), { kept: [], refused: [], lines: 1 })
  assert.equal(files.test.text(), JSON.stringify({ entry: es[4] }) + '\n')
})

test('importBatch keeps the rates part of a phone entry unchanged', async () => {
  const e = entry(1, { basis: { methods: ['technical', 'risk', 'scenarios'], parts: ['candles', 'benchmark', 'rates'], version: 2 } })
  const { io, files } = fakeIo()
  assert.equal((await importBatch({ runs: [ratingOf(e)], books: { test: JSON.stringify({ entry: e }) } }, io, NOW)).lines, 1)
  assert.equal(files.test.text(), JSON.stringify({ entry: e }) + '\n')
  assert.deepEqual((await io.book('test').read()).entries, [e])
})

test('importBatch takes a rating with the portrait parts and a portrait run with its description; a broken description is refused', async () => {
  const e = entry(1, { basis: { methods: ['technical', 'risk', 'scenarios'], parts: ['fundamentals', 'sec-profile', 'description'], version: 2 } })
  const about = { text: 'Software maker.', source: 'Yahoo Finance', date: '2026-12-10' }
  const portrait = (id: string, x: unknown) => run(id, { method: 'profile', sheet: { method: 'profile', lang: 'de', notes: [], facts: [], gaps: [], about: x } })
  const { io, files } = fakeIo()
  const r = await importBatch({ runs: [ratingOf(e), portrait('2026-01-01_2', about), portrait('2026-01-01_3', { ...about, text: 5 })], books: { test: JSON.stringify({ entry: e }) } }, io, NOW)
  assert.deepEqual(r, { kept: [e.id, '2026-01-01_2'], refused: ['2026-01-01_3'], lines: 1 })
  assert.equal(files.test.text(), JSON.stringify({ entry: e }) + '\n')
})

test('importBatch takes a rating with the part sec-quarter and a quarterly review run', async () => {
  const e = entry(1, { basis: { methods: ['technical', 'risk', 'scenarios'], parts: ['fundamentals', 'sec-profile', 'sec-quarter'], version: 2 } })
  const quarter = run('2026-01-01_2', { method: 'quarter', sheet: { method: 'quarter', lang: 'de', notes: [], facts: [], gaps: [] } })
  const { io, files } = fakeIo()
  const text = JSON.stringify({ entry: e })
  assert.deepEqual(await importBatch({ runs: [ratingOf(e), quarter], books: { test: text } }, io, NOW), { kept: [e.id, quarter.id], refused: [], lines: 1 })
  assert.equal(files.test.text(), text + '\n')
  assert.deepEqual((await io.book('test').read()).entries, [e])
})

test('importBatch takes a rating with the part sec-filing and a risks run with its excerpts', async () => {
  const e = entry(1, { basis: { methods: ['technical', 'risk', 'scenarios'], parts: ['fundamentals', 'sec-quarter', 'sec-filing'], version: 2 } })
  const reading = [{ title: 'Risiken im Jahresbericht (Überschriften)', text: 'R1. We face intense competition', source: 'SEC (10-K vom 2026-07-29)', date: '2026-07-29' }]
  const filing = run('2026-01-01_2', { method: 'filing', sheet: { method: 'filing', lang: 'de', notes: [], facts: [], gaps: [], reading } })
  const { io, files } = fakeIo()
  const text = JSON.stringify({ entry: e })
  assert.deepEqual(await importBatch({ runs: [ratingOf(e), filing], books: { test: text } }, io, NOW), { kept: [e.id, filing.id], refused: [], lines: 1 })
  assert.equal(files.test.text(), text + '\n')
})

test('importBatch and merge take a rating with the part sec-peers', async () => {
  const e = entry(1, { basis: { methods: ['technical', 'risk', 'scenarios'], parts: ['candles', 'fundamentals', 'sec-peers'], version: 2 } })
  const { io, files } = fakeIo()
  const text = JSON.stringify({ entry: e })
  const list = run('2026-01-01_2', { method: 'peers', sheet: { method: 'peers', lang: 'de', notes: [], facts: [], gaps: [] } })
  assert.deepEqual(await importBatch({ runs: [ratingOf(e), list], books: { test: text } }, io, NOW), { kept: [e.id, list.id], refused: [], lines: 1 })
  assert.equal(files.test.text(), text + '\n')
  const other = fakeIo().io.book('test')
  await other.merge(text, 'test')
  assert.deepEqual((await other.read()).entries, [e])
})

test('checkPhoneRun takes a rating with a final report and refuses a broken counter rating', () => {
  const rated = (rating: Record<string, unknown>, over: Record<string, unknown> = {}) =>
    run('2026-01-01_9', { method: 'rating', sheet: { method: 'rating', lang: 'de', notes: [], facts: [], gaps: [] }, rating, ...over })
  const ok = { final: 'Hold', draft: 'Buy', counter: 'Underweight', horizon: 'MEDIUM', reason: null, risk: null }
  const parts = { draftReport: 'd', counterReport: 'c', draftCheck: { untagged: 0, mismatched: 0, misquoted: 0 }, turned: true }
  assert.ok(checkPhoneRun(rated(ok, parts)))
  assert.ok(checkPhoneRun(rated({ ...ok, counter: undefined })))
  assert.equal(checkPhoneRun(rated({ ...ok, counter: 'Moon' }, parts)), null)
  assert.equal(checkPhoneRun(rated(ok, { ...parts, draftCheck: { untagged: -1, mismatched: 0, misquoted: 0 } })), null)
})
