import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { getLang } from '../shared/i18n.ts'
import { checkRunRequest, checkSaved, runAnalysis, settleDue, type NewAnalysis, type RunDeps, type Step } from './analysisRun.ts'
import type { Daily } from '../shared/analysis/asof.ts'
import type { BookEntry, BookKind } from '../shared/analysis/book.ts'
import { WEIGHING } from '../shared/analysis/prompts.ts'
import { createBook, type Book } from './decisionsFile.ts'
import type { ChatRequest, ChatResult } from './llm.ts'

const NOW = Date.UTC(2026, 11, 10, 12) // ms
const START = NOW / 1000 - 301 * 86400
const daily = (symbol: string): Daily => ({
  symbol,
  candles: Array.from({ length: 300 }, (_, i) => {
    const close = 100 + 10 * Math.sin(i / 7) + i * 0.1
    return { time: Math.floor(START / 86400) * 86400 + i * 86400, open: close, high: close + 1, low: close - 1, close, volume: 10 }
  }),
  currency: 'USDT',
  source: 'Binance'
})

// One temporary folder per call, a book per kind in it.
const books = (): ((k: BookKind) => Book) => {
  let dir = ''
  const m = new Map<BookKind, Book>()
  return (k) => {
    let b = m.get(k)
    if (!b) m.set(k, (b = createBook(join((dir ||= mkdtempSync(join(tmpdir(), 'kandleos-book-'))), k))))
    return b
  }
}

function deps(over: Partial<RunDeps> = {}, answer = 'Der Kurs [1] ist da.'): RunDeps & { steps: Step[]; asked: ChatRequest[] } {
  const steps: Step[] = []
  const asked: ChatRequest[] = []
  return {
    steps,
    asked,
    daily: async (symbol) => daily(symbol),
    events: async () => ({ deals: [], filings: [], news: [], notes: [], fetchedAt: 0 }),
    riskFree: async () => ({ what: 'rate', reason: 'no key' }),
    chat: async (r): Promise<ChatResult> => {
      asked.push(r)
      return { text: answer, stop: 'end', tokensIn: 10, tokensOut: 20 }
    },
    now: () => NOW,
    // The fact texts follow the app's language, so the check must read the same one.
    lang: () => getLang(),
    onStep: (s) => steps.push(s),
    cancelled: () => false,
    appVersion: '1.1.0',
    modelReady: async () => false,
    forecast: async () => {
      throw new Error('forecast must not be called')
    },
    record: async () => null,
    saved: async () => null,
    book: books(),
    ...over
  }
}
const req = { method: 'technical', symbols: ['ETHUSDT'], provider: 'lmstudio', model: 'qwen/qwen3-30b-a3b' }

test('checkRunRequest refuses wrong counts, duplicates and odd fields', () => {
  assert.throws(() => checkRunRequest({ ...req, method: 'compare' }))
  assert.throws(() => checkRunRequest({ ...req, method: 'compare', symbols: ['ETHUSDT', 'ETHUSDT'] }))
  assert.throws(() => checkRunRequest({ ...req, symbols: ['ETHUSDT', 'BTCUSDT'] }))
  assert.throws(() => checkRunRequest({ ...req, provider: 'tauric' }))
  assert.throws(() => checkRunRequest({ ...req, serverUrl: 'file:///etc' }))
  assert.throws(() => checkRunRequest({ ...req, symbols: ['eth usdt'] }))
  assert.deepEqual(checkRunRequest({ ...req, method: 'compare', symbols: ['ETHUSDT', 'BTCUSDT'], extra: 1 }).symbols, ['ETHUSDT', 'BTCUSDT'])
})

test('a full run checks the figures and adds the sources', async () => {
  const d = deps()
  const close = (await runAnalysis(req, deps())).sheet.facts[0]
  const answer = `Schlusskurs ${close.text} [1], RSI 14 bei 999 [2].`
  const r = await runAnalysis(req, deps({}, answer))
  assert.deepEqual(r.check, { untagged: 0, mismatched: 1 })
  assert.match(r.report, /≠/)
  assert.match(r.report, /### (Quellen|Sources)/)
  assert.equal(r.format, 1)
  assert.match(r.id, /^2026-12-10_\d+$/)
  await runAnalysis(req, d)
  assert.deepEqual(d.steps, ['data', 'compute', 'write', 'check'])
  assert.equal(d.asked[0].maxTokens, 16000)
  assert.equal(d.asked[0].provider, 'lmstudio')
})

test('a cut-off answer gets a note', async () => {
  const d = deps({ chat: async () => ({ text: 'Text', stop: 'length', tokensIn: 1, tokensOut: 1 }) })
  assert.match((await runAnalysis(req, d)).report, /abgeschnitten|cut off/)
})

test('cancel between steps stops before the model is asked', async () => {
  let n = 0
  const d = deps({ cancelled: () => n++ > 0 })
  await assert.rejects(runAnalysis(req, d), /abgebrochen|canceled/)
  assert.equal(d.asked.length, 0)
})

test('a model error passes through', async () => {
  const d = deps({ chat: async () => { throw new Error('LM Studio HTTP 500') } })
  await assert.rejects(runAnalysis(req, d), /LM Studio HTTP 500/)
})

test('risk asks the index too, compare asks every value', async () => {
  const asked: string[] = []
  const d = deps({ daily: async (s) => (asked.push(s), daily(s)) })
  await runAnalysis({ ...req, method: 'risk' }, d)
  assert.deepEqual(asked, ['ETHUSDT', 'BTCUSDT'])
  asked.length = 0
  await runAnalysis({ ...req, method: 'compare', symbols: ['ETHUSDT', 'SOLUSDT'] }, d)
  assert.deepEqual(asked.sort(), ['BTCUSDT', 'ETHUSDT', 'SOLUSDT'])
})

test('no prices at all is an error, not an empty report', async () => {
  const d = deps({ daily: async (s) => ({ what: `Prices ${s}`, reason: 'off' }) })
  await assert.rejects(runAnalysis(req, d), /off/)
  assert.equal(d.asked.length, 0)
})

test('technical fetches no index, crypto risk asks no events, stock risk does', async () => {
  const asked: string[] = []
  let events = 0
  const d = deps({ daily: async (s) => (asked.push(s), daily(s)), events: async () => (events++, { deals: [], filings: [], news: [], notes: [], fetchedAt: 0 }) })
  await runAnalysis(req, d)
  assert.deepEqual(asked, ['ETHUSDT'])
  await runAnalysis({ ...req, method: 'risk' }, d)
  assert.equal(events, 0)
  await runAnalysis({ ...req, method: 'risk', symbols: ['AAPL'] }, d)
  assert.equal(events, 1)
})

// ---- Stage 1b: scenarios, rating, thesis ----

const rating = { ...req, method: 'rating' }
const line = (r: string, h = 'MEDIUM') => `KANDLEOS-RATING: ${r}; HORIZON: ${h}`
// Answers by role: the counter-review, the lesson and the report each have their own system prompt.
function answers(write: string, counter: string | Error, lesson: string | Error = 'The trend held, the risk was overrated.') {
  const asked: ChatRequest[] = []
  const chat = async (r: ChatRequest): Promise<ChatResult> => {
    asked.push(r)
    const sys = r.messages[0].content
    const a = sys.startsWith('You write a counter-review') ? counter : sys.startsWith('Write 2 to 4 sentences') ? lesson : write
    if (a instanceof Error) throw a
    return { text: a, stop: 'end', tokensIn: 1, tokensOut: 2 }
  }
  return { asked, chat }
}
// Chronos-2 shaped output: 64 steps of 21 rising quantiles around each series' last close.
const forecast = async (series: number[][]) =>
  series.map((s) => Array.from({ length: 64 }, () => Array.from({ length: 21 }, (_, k) => s[s.length - 1] * (1 + (k - 10) * 0.01))))
const DRAFT = `Draft without figures.\n\n${line('Hold')}\nKANDLEOS-REASON: Trend weak.`
const COUNTER = `The case against.\n\n## ${WEIGHING.en}\n\nThe risks weigh more.\n\n${line('Underweight', 'SHORT')}`

test('checkRunRequest knows the new methods and their fields', () => {
  for (const method of ['scenarios', 'rating']) {
    assert.equal(checkRunRequest({ ...req, method }).method, method)
    assert.throws(() => checkRunRequest({ ...req, method, symbols: ['ETHUSDT', 'BTCUSDT'] }))
  }
  assert.throws(() => checkRunRequest({ ...req, method: 'thesis' }))
  assert.throws(() => checkRunRequest({ ...req, method: 'thesis', sourceId: '2026-12-10' }))
  assert.equal(checkRunRequest({ ...req, method: 'thesis', sourceId: '2026-12-10_123' }).sourceId, '2026-12-10_123')
  assert.throws(() => checkRunRequest({ ...rating, book: 'replay' }))
  assert.throws(() => checkRunRequest({ ...rating, calibrate: 'yes' }))
  assert.equal(checkRunRequest({ ...rating, book: 'test', calibrate: true }).book, 'test')
})

test('scenarios without the model never downloads', async () => {
  let called = 0
  const d = deps({ forecast: async () => (called++, []) })
  await assert.rejects(runAnalysis({ ...req, method: 'scenarios' }, d), /Prognosemodell noch nicht geladen|Forecast model not loaded yet/)
  assert.equal(called, 0)
  assert.equal(d.asked.length, 0)
  // A failing model is a gap without its error text (it may name a local path), never a crash; scenarios alone then have no facts.
  const boom = deps({ modelReady: async () => true, forecast: async () => { throw new Error('boom C:\\Users\\x') } })
  await assert.rejects(runAnalysis({ ...req, method: 'scenarios' }, boom), (e: Error) => /Prognose fehlgeschlagen|Forecast failed/.test(e.message) && !/boom|Users/.test(e.message))
  // Malformed output throws inside fillScenarios after its first facts: none of them may stay.
  const odd = deps({ modelReady: async () => true, forecast: async () => [[]] })
  await assert.rejects(runAnalysis({ ...req, method: 'scenarios' }, odd), /Prognose fehlgeschlagen|Forecast failed/)
  assert.equal(odd.asked.length, 0)
})

test('scenarios with the model write a report on the forecast facts', async () => {
  const keys: string[] = []
  const d = deps({ modelReady: async () => true, forecast, record: async (k) => (keys.push(k), null) })
  const r = await runAnalysis({ ...req, method: 'scenarios' }, d)
  assert.deepEqual(d.steps, ['data', 'compute', 'write', 'check'])
  assert.equal(r.sheet.method, 'scenarios')
  assert.ok(r.sheet.facts.some((f) => f.source === 'Chronos-2 (KandleOS)'))
  assert.deepEqual(keys, ['ETHUSDT|1D|64'])
})

test("rating makes one book entry with the counter's rating", async () => {
  const a = answers(DRAFT, COUNTER)
  const d = deps({ chat: a.chat })
  const r = await runAnalysis(rating, d)
  assert.deepEqual(d.steps, ['data', 'settle', 'lessons', 'compute', 'write', 'counter', 'check'])
  // The book's reason is stored with the rating too.
  assert.deepEqual(r.rating, { final: 'Underweight', draft: 'Hold', horizon: 'SHORT', reason: 'The risks weigh more.' })
  // The counter sees the draft's rating line; raw keeps the text without it.
  const counterAsk = a.asked.find((x) => x.messages[0].content.startsWith('You write a counter-review'))!
  assert.match(counterAsk.messages[1].content, /KANDLEOS-RATING: Hold; HORIZON: MEDIUM/)
  assert.equal(r.bookEntry, true)
  assert.equal(r.book, 'live')
  assert.equal(r.raw, 'Draft without figures.')
  assert.doesNotMatch(r.report, /KANDLEOS/)
  assert.match(r.report, /^Draft without figures\.\n\n## (Gegenprüfung|Counter-review)\n\nThe case against\./)
  assert.match(r.report, /### (Quellen|Sources)/)
  assert.deepEqual(r.counter, { untagged: 0, mismatched: 0 })
  assert.deepEqual(r.tokens, { in: 2, out: 4 })
  assert.ok(a.asked.every((x) => x.maxTokens === 16000))
  const { entries } = await d.book('live').read()
  assert.equal(entries.length, 1)
  const e = entries[0]
  assert.equal(e.id, r.id)
  assert.equal(e.rating, 'Underweight')
  assert.equal(e.draft, 'Hold')
  assert.equal(e.reason, 'The risks weigh more.')
  assert.equal(e.bench, 'BTCUSDT')
  assert.equal(e.benchSource, 'Binance')
  assert.equal(e.source, 'Binance')
  assert.equal(e.timeZone, 'UTC')
  assert.equal(e.baseTime, daily('ETHUSDT').candles.at(-1)!.time)
  assert.deepEqual(e.basis, { methods: ['technical', 'risk', 'scenarios'], parts: ['candles', 'benchmark'], version: 1 })
})

test('a ready model adds the forecast part; a failing one leaves a gap and the run goes on', async () => {
  const ok = deps({ chat: answers(DRAFT, COUNTER).chat, modelReady: async () => true, forecast })
  await runAnalysis(rating, ok)
  assert.deepEqual((await ok.book('live').read()).entries[0].basis.parts, ['candles', 'benchmark', 'forecast'])
  const boom = deps({ chat: answers(DRAFT, COUNTER).chat, modelReady: async () => true, forecast: async () => { throw new Error('boom') } })
  const r = await runAnalysis(rating, boom)
  assert.ok(r.sheet.gaps.some((g) => /Prognose fehlgeschlagen|Forecast failed/.test(g.reason)))
  assert.doesNotMatch(JSON.stringify(r.sheet), /boom/)
  assert.deepEqual((await boom.book('live').read()).entries[0].basis.parts, ['candles', 'benchmark'])
})

test('counter failure keeps the first report', async () => {
  const d = deps({ chat: answers(DRAFT, new Error('HTTP 500')).chat })
  const r = await runAnalysis(rating, d)
  assert.match(r.report, /^Draft without figures\.\n\n> (Gegenprüfung fehlgeschlagen|Counter-review failed): HTTP 500/)
  assert.doesNotMatch(r.report, /## (Gegenprüfung|Counter-review)/)
  assert.doesNotMatch(r.report, /ohne gültige Bewertungszeile|without a valid rating line/)
  assert.equal(r.rating?.final, 'Hold')
  assert.equal(r.rating?.reason, 'Trend weak.')
  assert.equal(r.counter?.failed, 'HTTP 500')
  assert.equal((await d.book('live').read()).entries[0].reason, 'Trend weak.')
  // An empty refusal counts as a failure too.
  const empty = deps({ chat: async (q) => ({ text: q.messages[0].content.startsWith('You write a counter-review') ? '' : DRAFT, stop: 'refusal', tokensIn: 0, tokensOut: 0 }) })
  assert.ok((await runAnalysis(rating, empty)).counter?.failed)
})

test('a counter without its line falls back to the draft with a note', async () => {
  const r = await runAnalysis(rating, deps({ chat: answers(DRAFT, 'Nothing to add.').chat }))
  assert.equal(r.rating?.final, 'Hold')
  assert.match(r.report, /ohne gültige Bewertungszeile|without a valid rating line/)
})

test('no rating line, no entry', async () => {
  const d = deps({ chat: answers('Draft.', 'Counter.').chat })
  const r = await runAnalysis(rating, d)
  assert.equal(r.bookEntry, false)
  assert.equal(r.rating, undefined)
  assert.match(r.report, /Keine gültige Bewertung|No valid rating/)
  assert.equal((await d.book('live').read()).entries.length, 0)
})

test('numbers in the counter text are checked', async () => {
  const r = await runAnalysis(rating, deps({ chat: answers(DRAFT, `There were 777 reasons.\n\n${line('Sell')}`).chat }))
  assert.equal(r.counter?.untagged, 1)
  assert.equal(r.check.untagged, 0)
  assert.match(r.report, /777 \[\?\]/)
})

test('test runs write to the test book only', async () => {
  const d = deps({ chat: answers(DRAFT, COUNTER).chat })
  const r = await runAnalysis({ ...rating, book: 'test' }, d)
  assert.equal(r.book, 'test')
  assert.equal((await d.book('test').read()).entries.length, 1)
  assert.equal((await d.book('live').read()).entries.length, 0)
})

const DUE_AT = NOW / 1000 - 30 * 86400
const due: BookEntry = {
  id: '2026-11-10_1', book: 'live', symbol: 'ETHUSDT', asOf: DUE_AT, decidedAt: DUE_AT * 1000, baseTime: DUE_AT, timeZone: 'UTC',
  rating: 'Buy', draft: null, horizon: 'MEDIUM', reason: 'Trend intact', provider: 'lmstudio', model: 'm', source: 'Binance',
  bench: 'BTCUSDT', benchSource: 'Binance', basis: { methods: ['technical'], parts: [], version: 1 }, appVersion: '1'
}

test('a due entry is settled and gets a lesson before the sheet', async () => {
  const a = answers(DRAFT, COUNTER)
  const d = deps({ chat: a.chat })
  await d.book('live').add(due)
  const r = await runAnalysis(rating, d)
  const b = await d.book('live').read('ETHUSDT')
  assert.deepEqual(b.settled.filter((s) => s.id === due.id).map((s) => s.h).sort(), [20, 5])
  assert.equal(b.lessons[due.id]?.text, 'The trend held, the risk was overrated.')
  assert.ok(r.sheet.facts.some((f) => /Überrendite der Bewertung vom|Excess return of the rating of/.test(f.label)))
  assert.ok(r.sheet.notes.some((n) => n.includes('The trend held')))
  assert.ok(a.asked.every((x) => x.maxTokens === 16000))
  // Lesson, report and counter-review: 1 in, 2 out each.
  assert.deepEqual(r.tokens, { in: 3, out: 6 })
  // Nothing is due any more: a second run asks no lesson.
  const before = a.asked.length
  await runAnalysis(rating, d)
  assert.equal(a.asked.length - before, 2)
})

test('lesson failure never loses the analysis', async () => {
  const d = deps({ chat: answers(DRAFT, COUNTER, new Error('lesson down')).chat })
  await d.book('live').add(due)
  const r = await runAnalysis(rating, d)
  assert.equal(r.rating?.final, 'Underweight')
  assert.deepEqual((await d.book('live').read('ETHUSDT')).lessons, {})
})

const thesis = { ...req, method: 'thesis', sourceId: '2026-12-05_1' }

test('thesis on an old analysis without raw is refused', async () => {
  const old = await runAnalysis(req, deps())
  delete old.raw
  for (const saved of [null, old]) {
    const d = deps({ saved: async () => saved })
    await assert.rejects(runAnalysis(thesis, d), /lässt sich nicht prüfen|cannot be reviewed/)
    assert.equal(d.asked.length, 0)
  }
})

test('thesis refuses a rating or thesis source', async () => {
  const r = await runAnalysis(rating, deps({ chat: answers(DRAFT, COUNTER).chat }))
  const t = { ...(await runAnalysis(req, deps())), method: 'thesis' as const }
  for (const saved of [r, t]) await assert.rejects(runAnalysis(thesis, deps({ saved: async () => saved })), /lässt sich nicht prüfen|cannot be reviewed/)
})

test('thesis on a compare source uses ALLOWED.compare', async () => {
  const saved = await runAnalysis({ ...req, method: 'compare', symbols: ['ETHUSDT', 'SOLUSDT'] }, deps({}, 'Compared draft.'))
  const asked: [string, string][] = []
  const d = deps({ saved: async (s, id) => (asked.push([s, id]), saved) }, 'All 4 values fell.')
  const r = await runAnalysis(thesis, d)
  assert.deepEqual(asked, [['ETHUSDT', '2026-12-05_1']])
  assert.deepEqual(d.steps, ['data', 'write', 'check'])
  assert.equal(r.method, 'thesis')
  assert.equal(r.sourceId, '2026-12-05_1')
  assert.deepEqual(r.check, { untagged: 0, mismatched: 0 })
  assert.match(d.asked[0].messages[1].content, /Compared draft\./)
  assert.deepEqual(r.sheet, saved.sheet)
  assert.notEqual(r.sheet, saved.sheet)
  assert.equal(r.bookEntry, undefined)
})

test('thesis keeps the saved cut-off', async () => {
  const saved: NewAnalysis = { ...(await runAnalysis(req, deps())), asOf: NOW / 1000 - 5 * 86400 }
  const d = deps({ saved: async () => saved })
  const r = await runAnalysis(thesis, d)
  assert.equal(r.asOf, saved.asOf)
  assert.equal(r.createdAt, NOW)
  // The id's day is the run's, so the list (sorted by name) keeps the review among the newest.
  assert.match(r.id, /^2026-12-10_\d+$/)
  assert.equal((await d.book('live').read()).entries.length, 0)
})

test('a value without index books no index', async () => {
  const d = deps({ chat: answers(DRAFT, COUNTER).chat })
  const r = await runAnalysis({ ...rating, symbols: ['BTCUSDT'] }, d)
  assert.equal(r.bookEntry, true)
  const e = (await d.book('live').read()).entries[0]
  assert.equal(e.bench, null)
  assert.equal(e.benchSource, null)
  assert.deepEqual(e.basis.parts, ['candles'])
})

test('settleDue asks each symbol once and swallows errors', async () => {
  const b = books()('test')
  for (const id of ['2026-11-10_1', '2026-11-10_2']) await b.add({ ...due, id, book: 'test' })
  const asked: string[] = []
  await settleDue(b, await b.due(), async (s) => (asked.push(s), daily(s)), NOW / 1000)
  assert.deepEqual(asked.sort(), ['BTCUSDT', 'ETHUSDT'])
  assert.equal((await b.read()).settled.length, 4)
  await settleDue(b, [{ ...due, id: '2026-11-10_3' }], async () => { throw new Error('down') }, NOW / 1000)
})

test('offline past the deadline drops nothing', async () => {
  const b = books()('test')
  await b.add({ ...due, book: 'test' })
  const gap = async () => ({ what: 'Prices', reason: 'offline' })
  await settleDue(b, await b.due(), gap, DUE_AT + 200 * 86400)
  await settleDue(b, await b.due(), async () => { throw new Error('offline') }, DUE_AT + 200 * 86400)
  assert.equal((await b.due()).length, 1)
  assert.deepEqual((await b.read()).dropped, [])
})

test('a value that cannot be loaded while another loads is given up after the deadline only', async () => {
  const b = books()('test')
  await b.add({ ...due, book: 'test' })
  const delisted = async (s: string) => (s === 'ETHUSDT' ? { what: 'Prices', reason: 'delisted' } : daily(s))
  await settleDue(b, await b.due(), delisted, NOW / 1000)
  assert.equal((await b.due()).length, 1)
  await settleDue(b, await b.due(), delisted, DUE_AT + 200 * 86400)
  assert.deepEqual((await b.read()).dropped.map((x) => x.h).sort(), [20, 5])
  assert.equal((await b.due()).length, 0)
})

test('one source down while another answers drops nothing of the down source', async () => {
  const b = books()('test')
  const stock = { ...due, id: '2026-11-10_2', book: 'test' as const, symbol: 'AAPL', source: 'Alpaca', bench: 'SPY', benchSource: 'Alpaca', timeZone: 'America/New_York' }
  assert.equal(await b.add(stock), true)
  await b.add({ ...due, book: 'test' })
  // The stock source is down, Binance answers: the stock entry stays open, the crypto one settles.
  const split = async (s: string) => (s.endsWith('USDT') ? daily(s) : { what: 'Prices', reason: 'HTTP 503' })
  await settleDue(b, await b.due(), split, DUE_AT + 200 * 86400)
  const r = await b.read()
  assert.deepEqual(r.dropped.filter((x) => x.id === stock.id), [])
  assert.deepEqual((await b.due()).map((e) => e.id), [stock.id])
})

test('an index on another source that is down is skipped, not given up', async () => {
  const b = books()('test')
  // Value from Binance, index from a source that is down: the index source answered nothing, so the entry waits.
  assert.equal(await b.add({ ...due, book: 'test', benchSource: 'Other' }), true)
  const noIndex = async (s: string) => (s === 'BTCUSDT' ? { what: 'Prices', reason: 'HTTP 503' } : daily(s))
  await settleDue(b, await b.due(), noIndex, DUE_AT + 200 * 86400)
  assert.deepEqual((await b.read()).dropped, [])
  assert.equal((await b.due()).length, 1)
})

test('prices from a fall-back source keep a past-deadline entry open while its own source is silent', async () => {
  const b = books()('test')
  // Stored as Finnhub; today every symbol comes from Yahoo (Finnhub down): nothing is given up.
  // Without an index, so only the value's own source check keeps it open.
  assert.equal(await b.add({ ...due, book: 'test', source: 'Finnhub', bench: null, benchSource: null }), true)
  const yahoo = async (s: string) => ({ ...daily(s), source: 'Yahoo' })
  await settleDue(b, await b.due(), yahoo, DUE_AT + 200 * 86400)
  assert.deepEqual((await b.read()).dropped, [])
  assert.equal((await b.due()).length, 1)
})

const s20 = { id: due.id, h: 20 as const, entryTime: DUE_AT, entry: 100, exitTime: DUE_AT + 5 * 86400, exit: 105, ret: 5, benchRet: 1, excess: 4 }

test('lessons alone are no basis: too few bars fail the run', async () => {
  // 20 rising bars: no technical facts, and without a drawdown no risk fact either.
  const short = (s: string): Daily => ({ ...daily(s), candles: daily(s).candles.slice(-20).map((c, i) => ({ ...c, open: 100 + i, high: 101 + i, low: 99 + i, close: 100 + i })) })
  // Without a lesson it fails already; a settled older rating must not change that.
  await assert.rejects(runAnalysis(rating, deps({ daily: async (s) => short(s) })))
  const a = answers(DRAFT, COUNTER)
  const d = deps({ chat: a.chat, daily: async (s) => short(s) })
  await d.book('live').add(due)
  await d.book('live').settle(due.id, 5, { ...s20, h: 5 })
  await d.book('live').settle(due.id, 20, s20)
  await d.book('live').addLesson(due.id, 'Old lesson.', 'm', 1)
  await assert.rejects(runAnalysis(rating, d))
  assert.equal(a.asked.length, 0)
  assert.equal((await d.book('live').read()).entries.length, 1)
})

test('no lesson is asked when the value has no prices', async () => {
  const a = answers(DRAFT, COUNTER)
  const d = deps({ chat: a.chat, daily: async (s) => ({ what: `Prices ${s}`, reason: 'off' }) })
  await d.book('live').add(due)
  await d.book('live').settle(due.id, 20, s20)
  await assert.rejects(runAnalysis(rating, d), /off/)
  assert.equal(a.asked.length, 0)
})

test('a stock rating books events and the risk-free rate as parts', async () => {
  const d = deps({
    chat: answers(DRAFT, COUNTER).chat,
    daily: async (s) => ({ ...daily(s), timeZone: 'America/New_York', source: 'Yahoo' }),
    events: async () => ({ deals: [], filings: [], news: [], notes: [], fetchedAt: 0, source: 'Finnhub' }),
    riskFree: async () => ({ pct: 4.2, date: '2026-12-09' })
  })
  const r = await runAnalysis({ ...rating, symbols: ['AAPL'] }, d)
  assert.equal(r.bookEntry, true)
  const e = (await d.book('live').read()).entries[0]
  assert.equal(e.timeZone, 'America/New_York')
  assert.ok(e.basis.parts.includes('events') && e.basis.parts.includes('riskFree'), e.basis.parts.join())
})

test('other methods check and show their text without stray rating lines', async () => {
  const r = await runAnalysis(req, deps({}, `Der Kurs [1] ist da.\n${line('Buy')}\nKANDLEOS-REASON: 777 reasons`))
  assert.deepEqual(r.check, { untagged: 0, mismatched: 0 })
  assert.doesNotMatch(r.report, /KANDLEOS|777/)
  assert.equal(r.raw, 'Der Kurs [1] ist da.')
})

test('a long reason is cut before its marks, a failed save gets a note', async () => {
  const long = `${'x'.repeat(395)} 777 end`
  const d = deps({ chat: answers(`Draft.\n\n${line('Buy')}\nKANDLEOS-REASON: ${long}`, 'Counter.').chat })
  const r = await runAnalysis(rating, d)
  const e = (await d.book('live').read()).entries[0]
  assert.equal(e.reason, `${'x'.repeat(395)} 777 [?] `)
  assert.equal(r.rating?.reason, e.reason)
  const real = books()
  const refused = deps({ chat: answers(DRAFT, COUNTER).chat, book: (k) => ({ ...real(k), add: async () => false }) })
  const f = await runAnalysis(rating, refused)
  assert.equal(f.bookEntry, false)
  assert.match(f.report, /Speichern fehlgeschlagen|saving failed/)
})

test('checkSaved lets a good file through and stops damaged ones', () => {
  const good = () => ({
    format: 1, id: '2026-01-02_1', method: 'technical', symbols: ['AAPL'], raw: 'text', asOf: 1,
    sheet: { method: 'technical', lang: 'de', notes: ['n'], facts: [{ id: 1, value: 2.5, unit: 'pct', text: '2,5 %' }] }
  })
  assert.ok(checkSaved(good()))
  const noRaw: Record<string, unknown> = good()
  delete noRaw.raw
  assert.equal(checkSaved(noRaw), null)
  const strValue = good()
  ;(strValue.sheet.facts[0] as { value: unknown }).value = '2'
  assert.equal(checkSaved(strValue), null)
  const badMethod = good()
  badMethod.sheet.method = 'astrology'
  assert.equal(checkSaved(badMethod), null)
  const noSymbols: Record<string, unknown> = good()
  delete noSymbols.symbols
  assert.equal(checkSaved(noSymbols), null)
  assert.equal(checkSaved(null), null)
})
