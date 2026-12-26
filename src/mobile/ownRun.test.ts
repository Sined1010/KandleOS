import { test, beforeEach } from 'node:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import assert from 'node:assert/strict'
import { netError, setHttp, type HttpInit, type HttpRes } from '../data/http.ts'
import type { Daily } from '../shared/analysis/asof.ts'
import type { RunDeps, RunRequest, Step } from '../main/analysisRun.ts'
import type { Files } from './storeFile.ts'
import { createOwnStore, type OwnStore } from './ownStore.ts'
import { useAlpacaKeyStore } from '../data/alpaca.ts'
import { setStockSource } from '../data/stocks.ts'
import { t } from '../shared/i18n.ts'
import type { BookEntry } from '../shared/analysis/book.ts'
import { FOLLOW_UP } from '../shared/analysis/tools.ts'
import type { PcSide } from './ownBook.ts'
import { createPhoneKeys } from './phoneKeys.ts'
import type { NewAnalysis } from '../main/analysisRun.ts'
import { checkPhoneRun, importBatch } from '../main/phoneImport.ts'
import { bookOn } from '../shared/analysis/bookStore.ts'
import { openStock, ownBook, ownCoverage, ownDeps, ownGiveUp, ownPeers, ownSettle, holdRuns, MODEL_LIMIT_MS, ownRunning, runOwn, type OwnOpts } from './ownRun.ts'

;(globalThis as { __APP_VERSION__?: string }).__APP_VERSION__ = '0.0.0-test'

function memFiles(disk = new Map<string, string>()): Files {
  return {
    read: async (p) => disk.get(p) ?? null,
    write: async (p, s) => void disk.set(p, s),
    rename: async (a, b) => {
      const s = disk.get(a)
      if (s === undefined) throw new Error('missing ' + a)
      disk.delete(a)
      disk.set(b, s)
    },
    list: async (d) => [...new Set([...disk.keys()].filter((p) => p.startsWith(d + '/')).map((p) => p.slice(d.length + 1).split('/')[0]))],
    remove: async (p) => void disk.delete(p)
  }
}

const NOW = Date.UTC(2026, 11, 10, 12)
const START = NOW / 1000 - 301 * 86400
const daily = (symbol: string, days = 300): Daily => ({
  symbol,
  candles: Array.from({ length: days }, (_, i) => {
    const close = 100 + 10 * Math.sin(i / 7) + i * 0.1
    return { time: Math.floor(START / 86400) * 86400 + i * 86400, open: close, high: close + 1, low: close - 1, close, volume: 10 }
  }),
  currency: 'USDT',
  source: 'Binance'
})

// Every request goes through this fake: a model call never leaves the test. Each answer is taken in turn.
let calls: string[] = []
let answers: (HttpRes | ((url: string, init: HttpInit) => Promise<HttpRes>))[] = []
const ok = (text: string, tokensIn = 1, tokensOut = 2): HttpRes => ({
  status: 200,
  ok: true,
  json: async () => ({ content: [{ type: 'text', text }], stop_reason: 'end_turn', usage: { input_tokens: tokensIn, output_tokens: tokensOut } }),
  text: async () => '',
  setCookies: []
})
const fail: HttpRes = { status: 500, ok: false, json: async () => ({ error: { message: 'boom' } }), text: async () => '', setCookies: [] }

beforeEach(() => {
  calls = []
  answers = []
  setHttp(async (url, init) => {
    calls.push(url)
    const a = answers.shift()
    if (!a) throw new Error('unexpected request ' + url)
    return typeof a === 'function' ? a(url, init) : a
  })
})

const ALONE: PcSide = { pcId: null, refused: new Set(), taken: new Set() }

function opts(over: Partial<OwnOpts> = {}, store: OwnStore = createOwnStore(memFiles())) {
  const steps: Step[] = []
  const screen: boolean[] = []
  const o: OwnOpts = {
    store,
    key: async (p) => (p === 'anthropic' ? 'test-key' : null),
    finnhub: () => '',
    cancelled: () => false,
    onStep: (s) => steps.push(s),
    used: { in: 0, out: 0 },
    secCache: { read: async () => null, write: async () => {} },
    screen: async (on) => void screen.push(on),
    side: async () => ALONE,
    ...over
  }
  return { o, steps, screen }
}
// What a test puts over the own deps: the prices from memory instead of the sources.
// No rates either: their requests would take the model's answers from the fake.
const deps = (over: Partial<RunDeps> = {}): Partial<RunDeps> => ({ daily: async (s: string) => daily(s), rates: async () => ({ what: 'Zinslage', reason: 'off' }), now: () => NOW, ...over })

const req: RunRequest = { method: 'technical', symbols: ['ETHUSDT'], provider: 'anthropic', model: 'claude-test' }

test('runOwn refuses before any model call: local provider, server address, past cut-off, scenarios, no key', async () => {
  const cases: [Record<string, unknown>, RegExp][] = [
    [{ provider: 'ollama' }, /Nur mit dem PC möglich|Only possible with the PC/],
    [{ provider: 'lmstudio' }, /Nur mit dem PC möglich|Only possible with the PC/],
    [{ serverUrl: 'http://localhost:1234' }, /Nur mit dem PC möglich|Only possible with the PC/],
    [{ book: 'replay', asOf: 1_700_000_000 }, /Nur mit dem PC möglich|Only possible with the PC/],
    [{ method: 'scenarios' }, /Nur mit dem PC möglich|Only possible with the PC/],
    [{ provider: 'openai' }, /(Kein API-Key für OpenAI hinterlegt|No API key saved for OpenAI)$/]
  ]
  for (const [over, re] of cases) {
    const { o, screen } = opts()
    await assert.rejects(runOwn({ ...req, ...over } as RunRequest, o, deps()), re)
    assert.deepEqual(calls, [])
    assert.deepEqual(screen, [])
  }
})

test('a second run while the first one runs is refused; the first one keeps the screen on', async () => {
  let release!: () => void
  const parked = new Promise<void>((r) => (release = r))
  const first = opts()
  const run1 = runOwn(req, first.o, deps({ daily: async (s: string) => (await parked, daily(s)) }))
  const second = opts()
  await assert.rejects(runOwn(req, second.o, deps()), /Es läuft bereits eine Analyse|An analysis is already running/)
  assert.deepEqual(calls, [])
  assert.deepEqual(second.screen, [])
  answers = [ok('DONE'), ok('Der Kurs ist da.')]
  release()
  await run1
  assert.deepEqual(first.screen, [true, false])
  // Over: the next run may start.
  const third = opts()
  answers = [ok('DONE'), ok('Der Kurs ist da.')]
  await runOwn(req, third.o, deps())
})

test('a failing second call names the tokens the first one used', async () => {
  const { o, screen } = opts()
  answers = [ok('DONE', 111, 22), fail]
  await assert.rejects(runOwn(req, o, deps()), (e: Error) => /HTTP 500/.test(e.message) && /(Tokens already used \(billed\): 111 in, 22 out|Bereits verbrauchte Tokens \(werden berechnet\): 111 ein, 22 aus)/.test(e.message) && !/test-key/.test(e.message))
  assert.equal(calls.length, 2)
  assert.deepEqual(o.used, { in: 111, out: 22, unsure: true })
  assert.deepEqual(screen, [true, false])
})

test('a failure before any model call adds no token sentence; keepScreenOn errors never stop the run', async () => {
  const { o } = opts({ screen: async () => { throw new Error('no plugin') } })
  await assert.rejects(runOwn(req, o, deps({ daily: async () => ({ what: 'Kurse', reason: 'down' }) })), (e: Error) => /down/.test(e.message) && !/Tokens/.test(e.message))
  const ok2 = opts({ screen: async () => { throw new Error('no plugin') } })
  answers = [ok('DONE'), ok('Der Kurs ist da.')]
  assert.equal((await runOwn(req, ok2.o, deps())).method, 'technical')
})

const DRAFT = 'Draft without figures.\n\nKANDLEOS-RATING: Hold; HORIZON: MEDIUM\nKANDLEOS-REASON: Trend weak.'
const COUNTER = 'The case against.\n\nKANDLEOS-RATING: Underweight; HORIZON: SHORT\nKANDLEOS-REASON: The risks weigh more.'
const FINAL = 'Final report.\n\nKANDLEOS-RATING: Underweight; HORIZON: SHORT\nKANDLEOS-REASON: The risks weigh more.'

test('a rating on the phone is listed and its entry is in the own live book', async () => {
  const { o, steps, screen } = opts()
  // Draft, counter-review and the final report, as on the PC.
  answers = [ok(DRAFT, 10, 20), ok(COUNTER, 30, 40), ok(FINAL, 5, 6)]
  const a = await runOwn({ ...req, method: 'rating', followUp: false }, o, deps())
  assert.equal(calls.length, 3)
  assert.ok(calls.every((u) => u.startsWith('https://api.anthropic.com/')))
  assert.equal(a.rating?.final, 'Underweight')
  assert.equal(a.rating?.counter, 'Underweight')
  assert.equal(a.draftReport, 'Draft without figures.')
  assert.equal(a.bookEntry, true)
  assert.equal(a.appVersion, '0.0.0-test')
  assert.ok(steps.includes('settle') && steps.includes('lessons'))
  assert.ok(a.sheet.gaps.some((g) => /Nur mit dem PC möglich|Only possible with the PC/.test(g.reason)))
  assert.deepEqual(o.used, { in: 45, out: 66 })
  assert.deepEqual(screen, [true, false])
  assert.deepEqual((await o.store.list('ETHUSDT')).map((x) => x.id), [a.id])
  assert.match(await o.store.book('live').ownText(), new RegExp(a.id))
  assert.equal(await o.store.book('test').ownText(), '')
  const view = await ownBook(o, 'live')
  assert.deepEqual(view.entries.map((e) => e.id), [a.id])
  assert.equal(view.rows.length, 1)
  // Nothing past its expected end yet: nothing to give up.
  const base = view.entries[0].baseTime
  assert.equal(await ownGiveUp(o.store, 'live', a.id, base + 86400), false)
  assert.equal(await ownGiveUp(o.store, 'live', a.id, base + 400 * 86400), true)
  assert.equal((await ownBook(o, 'live')).dropped.length, 2)
  assert.equal(await ownGiveUp(o.store, 'live', '../x'), false)
})

test('the PC takes what a run on the phone saves, whatever the method, and the entry of a rating', async () => {
  const aapl = JSON.parse(readFileSync(join(import.meta.dirname, '../shared/sec/testdata/quarter/aapl.json'), 'utf8'))
  const { o } = opts()
  // Real headlines quote; the longest ones a source sends.
  const news = Array.from({ length: 20 }, (_, i) => ({ time: NOW / 1000 - 3600 * i, headline: `${i} „Größte Übernahme“ `.padEnd(300, 'ü'), source: 'Reuters', url: 'https://example.com/' + i }))
  let at = NOW
  const own = deps({
    now: () => at,
    daily: async (s) => (s === 'GONE' ? { what: 'Kurse GONE', reason: 'off' } : { ...daily(s), currency: 'USD', timeZone: 'America/New_York', source: 'Yahoo' }),
    company: async () => aapl,
    insider: async () => ({ what: 'Insider', reason: 'off' }),
    description: async () => 'Makes phones and computers.',
    tenYear: async () => ({ pct: 4.2, date: '2026-12-09' }),
    splitFactor: async () => 1,
    candidates: async () => ({ what: 'Firmen', reason: 'off' }),
    events: async () => ({ deals: [], filings: [], news, notes: [], source: 'Finnhub', fetchedAt: 0 })
  })
  const start = (method: string, over: object = {}) => (at++, runOwn({ ...req, method, symbols: ['AAPL'], followUp: false, ...over } as RunRequest, o, own))
  const text = 'Der Kurs ist da. „Größte Übernahme“ steigt um 5 %.'
  const runs: NewAnalysis[] = []
  for (const method of ['technical', 'risk', 'valuation', 'profile', 'quarter']) {
    answers = [ok(text)]
    runs.push(await start(method))
  }
  answers = [ok(text)]
  // A value without prices stays out of the sheet, not out of the run.
  runs.push(await start('compare', { symbols: ['AAPL', 'MSFT', 'GONE'] }))
  assert.deepEqual(runs.at(-1)!.sheet.symbols, ['AAPL', 'MSFT'])
  answers = [ok(text)]
  runs.push(await start('watchlist', { symbols: ['AAPL', 'MSFT', 'NVDA'], folderId: '12345678-1234-1234-1234-123456789abc' }))
  // A thesis review keeps the older cut-off of its source, here a replay run copied from the PC; on the phone too it starts for a normal run.
  answers = [ok(text)]
  at++
  runs.push(await runOwn({ ...req, method: 'thesis', symbols: ['AAPL'], sourceId: runs[0].id }, opts({}, { ...o.store, saved: async () => ({ ...runs[0], replay: true, asOf: runs[0].asOf - 60 * 86400 }) } as OwnStore).o, own))
  answers = [ok(DRAFT), ok(COUNTER), ok(FINAL)]
  const rating = await start('rating')
  answers = [ok(DRAFT), fail]
  runs.push(await start('rating', { book: 'test' }))
  // As it arrives: through JSON.
  for (const a of [...runs, rating]) assert.equal(typeof checkPhoneRun(JSON.parse(JSON.stringify(a)), NOW), 'object', a.method)

  const saved: NewAnalysis[] = []
  let book = ''
  const pc = bookOn({ read: async () => book, append: async (s) => void (book += s) })
  const io = { saveRun: async (a: NewAnalysis) => saved.push(a) > 0, hasRun: async () => false, runOf: async (_s: string, id: string) => saved.find((a) => a.id === id) ?? null, phoneRuns: async () => ({ n: 0, bytes: 0 }), hasSource: () => true, isGone: () => false, book: () => pc }
  const r = await importBatch(JSON.parse(JSON.stringify({ runs: [rating], books: { live: await o.store.book('live').ownText() } })), io, at)
  assert.deepEqual(r, { runs: { [rating.id]: 'new' }, entries: { [rating.id]: 'new' } })
  assert.equal((await pc.read()).entries[0].id, rating.id)
})

test('a thesis review too long for the model costs nothing on the phone', async () => {
  const { o } = opts()
  answers = [ok('Der Kurs ist da.')]
  const a = await runOwn({ ...req, followUp: false }, o, deps())
  const long = { ...o.store, saved: async () => ({ ...a, raw: 'x'.repeat(200_000) }) } as OwnStore
  await assert.rejects(runOwn({ ...req, method: 'thesis', sourceId: a.id }, opts({}, long).o, deps()), (e: Error) => e.message === t('Diese Analyse ist zu lang für das gewählte Modell'))
  assert.equal(calls.length, 1)
})

/** Without an answer the request may be billed all the same: the text says so. */
const NO_ANSWER = /Keine Antwort vom Server\. .* Geld kosten|No answer from the server\. .* cost money/

/** Lets everything run that waits for no timer, until `n` requests were sent. */
const sentCalls = async (n: number) => {
  for (let i = 0; i < 1000 && calls.length < n; i++) await new Promise((r) => setImmediate(r))
  assert.equal(calls.length, n)
}

test('a model answer that never ends frees the phone after 10 minutes; its late answer changes nothing', async (ctx) => {
  ctx.mock.timers.enable({ apis: ['setTimeout'] })
  const rating: RunRequest = { ...req, method: 'rating', followUp: false }
  const first = opts()
  let late!: (r: HttpRes) => void
  answers = [() => new Promise((r) => (late = r))]
  const run1 = assert.rejects(runOwn(rating, first.o, deps()), (e: Error) => NO_ANSWER.test(e.message) && !/test-key/.test(e.message))
  await sentCalls(1)
  ctx.mock.timers.tick(MODEL_LIMIT_MS - 1)
  await new Promise((r) => setImmediate(r))
  assert.equal(ownRunning(), true)
  ctx.mock.timers.tick(1)
  await run1
  assert.equal(ownRunning(), false)
  assert.deepEqual(first.screen, [true, false])
  assert.equal(calls.length, 1, 'no second paid try')

  // A new run is under way when the old answer comes, a refusal at that: it must not pause the provider for the new one.
  const second = opts()
  let draft!: (r: HttpRes) => void
  answers = [() => new Promise((r) => (draft = r)), ok(COUNTER, 30, 40), ok(FINAL, 5, 6)]
  const run2 = runOwn(rating, second.o, deps())
  await sentCalls(2)
  late({ ...fail, status: 429 })
  await new Promise((r) => setImmediate(r))
  assert.equal(ownRunning(), true)
  draft(ok(DRAFT, 10, 20))
  const a = await run2
  assert.equal(calls.length, 4)
  assert.equal(a.rating?.final, 'Underweight')
  assert.deepEqual(second.o.used, { in: 45, out: 66 })
  assert.deepEqual(first.o.used, { in: 0, out: 0, unsure: true })
  assert.deepEqual(await first.o.store.list('ETHUSDT'), [])
  assert.equal(await first.o.store.book('live').ownText(), '')
})

test('a request that got no answer names the possible cost, without Android\'s own words; one that surely never left does not', async () => {
  const said = async (...failed: Error[]) => {
    answers = failed.map((e) => async () => Promise.reject(e))
    return runOwn({ ...req, followUp: failed.length > 1 }, opts().o, deps()).then(() => assert.fail('no error'), (e: Error) => e.message)
  }
  const may = `Anthropic: ${t('Keine Antwort vom Server. Die Anfrage kann beim Anbieter trotzdem Geld kosten.')}`
  for (const e of [netError('timeout', 'SocketTimeoutException'), netError('unexpected end of stream on com.android.okhttp.Address@1f', 'IOException'), netError('Software caused connection abort', 'SocketException'), netError('Read error: ssl=0x7: I/O error during system call', 'SSLException'), netError('')])
    assert.equal(await said(e), may)
  const offline = netError('', 'UnknownHostException')
  for (const e of [offline, netError('failed to connect to api.anthropic.com/1.2.3.4 (port 443)', 'ConnectException'), netError('Network is unreachable', 'ConnectException')])
    assert.equal(await said(e), `Anthropic: ${t('Keine Internetverbindung')}`)
  assert.equal(await said(netError('failed to connect to api.anthropic.com/1.2.3.4 (port 443) after 600000ms', 'SocketTimeoutException')), `Anthropic: ${t('Keine Antwort vom Server')}`)
  assert.equal(await said(netError('java.security.cert.CertPathValidatorException: Trust anchor not found', 'SSLHandshakeException')), `Anthropic: ${t('Keine Antwort vom Server')}`)
  // An error answer without a body: Android does not tell a refusal from a gateway's timeout, behind which the work may be done.
  assert.equal(await said(netError('https://api.anthropic.com/v1/messages', 'FileNotFoundException')), `Anthropic: ${t('Der Anbieter hat mit einem Fehler geantwortet')}\n${t('Eine fehlgeschlagene Anfrage kann beim Anbieter trotzdem Geld kosten.')}`)
  // Cut in the follow-up, then offline: the last error alone would read as if nothing had been sent.
  assert.equal(await said(netError('Software caused connection abort', 'SocketException'), offline), `Anthropic: ${t('Keine Internetverbindung')}\n${t('Eine fehlgeschlagene Anfrage kann beim Anbieter trotzdem Geld kosten.')}`)
})

test('a key that cannot be read in the middle of a run: nothing was sent, no word of a cost', async () => {
  let reads = 0
  const { o } = opts({ key: async () => { if (reads++) throw new Error('keystore locked'); return 'test-key' } })
  await assert.rejects(runOwn({ ...req, followUp: false }, o, deps()), { message: 'keystore locked' })
  assert.deepEqual(calls, [])
})

test('an answer without usable text is billed: the failed run names its tokens, a saved one counts them', async () => {
  const empty = (stop_reason: string, input_tokens: number, output_tokens: number): HttpRes => ({ ...ok(''), json: async () => ({ content: [], stop_reason, usage: { input_tokens, output_tokens } }) })
  for (const stop of ['max_tokens', 'refusal']) {
    const { o } = opts()
    answers = [empty(stop, 111, 22)]
    await assert.rejects(runOwn({ ...req, followUp: false }, o, deps()), /(Tokens already used \(billed\): 111 in, 22 out|Bereits verbrauchte Tokens \(werden berechnet\): 111 ein, 22 aus)$/)
    assert.equal(calls.length, 1)
    calls = []
  }
  const { o } = opts()
  answers = [ok(DRAFT, 10, 20), ok(COUNTER, 30, 40), empty('max_tokens', 5, 600)]
  const a = await runOwn({ ...req, method: 'rating', followUp: false }, o, deps())
  assert.deepEqual(a.tokens, { in: 45, out: 660 })
  assert.deepEqual((await o.store.list('ETHUSDT'))[0].tokens, { in: 45, out: 660 })
})

test('the tries for a lesson stay on this phone over a restart, in a file of their own', async () => {
  const disk = new Map<string, string>()
  const store = () => createOwnStore(memFiles(disk)).lessonTries
  assert.deepEqual([await store().take('2026-12-01_1'), await store().take('2026-12-01_1'), await store().take('2026-12-01_1')], [true, true, false])
  assert.deepEqual([...disk.keys()], ['ai/lesson-tries.json'])
  const { o } = opts({}, createOwnStore(memFiles(disk)))
  assert.equal(await ownDeps(o, ALONE).lessonTries.take('2026-12-01_1'), false)
})

test('a follow-up step that never ends stops after its own shorter limit; it is not asked again and the report is written', async (ctx) => {
  ctx.mock.timers.enable({ apis: ['setTimeout'] })
  const { o } = opts()
  let late!: (r: HttpRes) => void
  answers = [() => new Promise((r) => (late = r)), ok('Der Kurs ist da.', 3, 4)]
  const run = runOwn(req, o, deps())
  await sentCalls(1)
  ctx.mock.timers.tick(FOLLOW_UP.stepMs.cloud - 1)
  await new Promise((r) => setImmediate(r))
  assert.equal(calls.length, 1)
  ctx.mock.timers.tick(1)
  await sentCalls(2)
  const a = await run
  assert.equal(calls.length, 2)
  assert.match(a.report, /(Nachholen abgebrochen|Follow-up stopped): /)
  assert.match(a.report, NO_ANSWER)
  late(ok('DONE', 100, 200))
  await new Promise((r) => setImmediate(r))
  assert.deepEqual(o.used, { in: 3, out: 4, unsure: true })
})

test('a quarterly review runs on the phone with its own deps: one model call, no rate, no market cap', async () => {
  const aapl = JSON.parse(readFileSync(join(import.meta.dirname, '../shared/sec/testdata/quarter/aapl.json'), 'utf8'))
  const { o } = opts()
  // Only the model call may leave: a rate, an exchange rate or a split would be an unexpected request.
  answers = [ok('Der Umsatz stieg.')]
  const a = await runOwn({ ...req, method: 'quarter', symbols: ['AAPL'] }, o, deps({ company: async () => aapl }))
  assert.equal(a.method, 'quarter')
  assert.equal(calls.length, 1)
  assert.ok(a.sheet.facts.length > 0)
  assert.ok(!a.sheet.facts.some((f) => f.label.startsWith(t('Börsenwert'))))
  assert.deepEqual(await o.store.ownIds(), [{ key: 'AAPL', id: a.id, origin: 'own' }])
})

test('ownRun filing ends with the gap "only with the PC" before any request', async () => {
  const { o } = opts()
  const d = ownDeps(o, ALONE)
  const gap = { what: t('Risiken im Jahresbericht'), reason: t('Nur mit dem PC möglich') }
  assert.deepEqual(await d.risks('AAPL', NOW / 1000), gap)
  assert.deepEqual(await d.reasons('AAPL', '0000320193-26-000026', NOW / 1000), { what: t('Begründungen aus dem Lagebericht'), reason: t('Nur mit dem PC möglich') })
  await assert.rejects(runOwn({ ...req, method: 'filing', symbols: ['AAPL'] }, o, deps()), (e: Error) => e.message === `${gap.what}: ${gap.reason}`)
  assert.deepEqual(calls, [])
})

test('book views refuse odd kinds', async () => {
  const { o } = opts()
  for (const view of [ownBook, ownSettle]) assert.deepEqual((await view(o, 'replay')).entries, [])
})

test('ownDeps: tools only for cloud providers, no forecast', async () => {
  const { o } = opts()
  const d = ownDeps(o, ALONE)
  assert.equal(await d.modelReady(), false)
  assert.equal(await d.record('x'), null)
  await assert.rejects(d.forecast([], []))
  assert.deepEqual(await d.canUseTools('anthropic', 'm'), { ok: true })
  assert.equal((await d.canUseTools('ollama', 'm')).ok, false)
  assert.deepEqual(calls, [])
})

test('ownDeps: the SEC data with the app version as User-Agent, cached in the phone\'s own cache', async () => {
  const keys: string[] = []
  const agents = new Set<string>()
  const { o } = opts({ secCache: { read: async () => null, write: async (k) => void keys.push(k) } })
  const json = (body: unknown): HttpRes => ({ status: 200, ok: true, json: async () => body, text: async () => JSON.stringify(body), setCookies: [] })
  const seen = (r: HttpRes) => (_url: string, init: HttpInit) => (agents.add(init.headers?.['User-Agent'] ?? ''), Promise.resolve(r))
  answers = [seen(json({ 0: { cik_str: 789019, ticker: 'MSFT' } })), seen(json({ name: 'MICROSOFT CORP', sic: '7372' })), seen(json({ facts: {} }))]
  const c = await ownDeps(o, ALONE).company('MSFT')
  assert.ok(!('reason' in c))
  assert.deepEqual([...agents], ['KandleOS/0.0.0-test kandleos@proton.me'])
  assert.equal(keys.length, 3)
  assert.ok(keys.includes('tickers'))
  // The Treasury gets the same app version.
  agents.clear()
  answers = [seen({ ...json({}), text: async () => '<feed></feed>' }), seen({ ...json({}), text: async () => '<feed></feed>' })]
  await ownDeps(o, ALONE).tenYear(Date.UTC(2024, 5, 4, 16) / 1000, 'USD')
  assert.deepEqual([...agents], ['KandleOS/0.0.0-test kandleos@proton.me'])
  // The rates too: the phone has a risk-free rate without any key.
  agents.clear()
  const urls: string[] = []
  setHttp(async (url, init) => (urls.push(url), seen({ ...json({}), text: async () => '<feed></feed>' })(url, init)))
  const rates = await ownDeps(o, ALONE).rates(Date.UTC(2024, 5, 4, 16) / 1000, 'USD')
  assert.ok('reason' in rates, 'empty year files: a gap')
  assert.ok(urls.length > 0 && urls.every((u) => u.includes('home.treasury.gov')), urls.join())
  assert.deepEqual([...agents], ['KandleOS/0.0.0-test kandleos@proton.me'])
})

test('ownDeps: prices are asked for again after a brief outage of the source, but not when only settling', async () => {
  const { o } = opts()
  let asked = 0
  setHttp(async () => (asked++ ? yahooBars('MSFT') : answer({}, 502)))
  setStockSource('yahoo')
  try {
    assert.ok('reason' in (await ownDeps(o, ALONE, true).daily('MSFT', NOW / 1000)))
    assert.equal(asked, 1)
    asked = 0
    assert.ok('candles' in (await ownDeps(o, ALONE).daily('MSFT', NOW / 1000)))
    assert.equal(asked, 2)
  } finally {
    setStockSource('none')
  }
})

test('ownDeps: the company description only with Yahoo as the source or extra, without a key', async () => {
  const { o } = opts()
  setStockSource('alpaca')
  assert.deepEqual(await ownDeps(o, ALONE).description('MSFT'), { what: t('Firmenbeschreibung'), reason: t('Nur mit Yahoo als Kursquelle oder Ergänzung') })
  assert.deepEqual(calls, [])
  const send = (body: unknown, text = ''): HttpRes => ({ status: 200, ok: true, json: async () => body, text: async () => text, setCookies: [] })
  setHttp(async (url) => (url.includes('getcrumb') ? send({}, 'crumb123') : send({ quoteSummary: { result: [{ assetProfile: { longBusinessSummary: 'Software maker.' } }] } })))
  setStockSource('yahoo')
  try {
    assert.equal(await ownDeps(o, ALONE).description('MSFT'), 'Software maker.')
  } finally {
    setStockSource('none')
  }
})

test('ownCoverage: no model; the forecast row says it needs the PC; rates without a key', () => {
  const rows = ownCoverage('rating', ['ETHUSDT'], { source: null, yahooExtra: false, hasFinnhub: false })
  const forecast = rows.find((r) => r.part === 'forecast')
  assert.equal(forecast?.state, 'none')
  assert.match(forecast?.reason ?? '', /Kurs-Szenarien nur mit dem PC|Price scenarios only with the PC/)
  assert.equal(rows.find((r) => r.part === 'riskFree')?.state, 'full')
  const filing = ownCoverage('filing', ['AAPL'], { source: null, yahooExtra: false, hasFinnhub: false }).find((r) => r.part === 'company')
  assert.equal(filing?.state, 'none')
  assert.match(filing?.reason ?? '', /Nur mit dem PC möglich|Only possible with the PC/)
  // A symbol without SEC filing keeps its more specific reason.
  const coin = ownCoverage('filing', ['ETHUSDT'], { source: null, yahooExtra: false, hasFinnhub: false }).find((r) => r.part === 'company')
  assert.equal(coin?.state, 'none')
  assert.match(coin?.reason ?? '', /US-Börsenmeldung|US stock-exchange filing|SEC/)
  assert.doesNotMatch(coin?.reason ?? '', /Nur mit dem PC möglich|Only possible with the PC/)
  assert.equal(ownCoverage('rating', ['AAPL'], { source: 'alpaca', yahooExtra: false, hasFinnhub: false }).find((r) => r.part === 'riskFree')?.state, 'full')
})

test('a run that cannot be saved fails with the token sentence', async () => {
  const store = { ...createOwnStore(memFiles()), saveRun: async () => { throw new Error('disk full') } } as OwnStore
  const { o } = opts({}, store)
  answers = [ok('DONE'), ok('Der Kurs ist da.')]
  await assert.rejects(runOwn(req, o, deps()), (e: Error) => /disk full/.test(e.message) && /Tokens|tokens/.test(e.message))
})

test('own run on the phone: SAP.DE goes the ISIN route with the phone cache and asks the EZB', async () => {
  const urls: string[] = []
  const written: string[] = []
  const csv = (rows: string[]) => `KEY,FREQ,CURRENCY,TIME_PERIOD,OBS_VALUE\n${rows.join('\n')}`
  const send = (body: unknown): HttpRes => ({ status: 200, ok: true, json: async () => body, text: async () => (typeof body === 'string' ? body : JSON.stringify(body)), setCookies: [] })
  setHttp(async (raw) => {
    const url = decodeURIComponent(raw)
    urls.push(url)
    if (url.includes('deutsche-boerse')) throw new Error('the phone must not load the Xetra list')
    if (url.includes('company_tickers')) return send({})
    if (url.includes('wikidata') && url.includes('P5531')) return send({ results: { bindings: [{ cik: { value: '0001000184' }, label: { value: 'SAP' } }] } })
    if (url.includes('wikidata')) return send({ results: { bindings: [{ isin: { value: 'DE0007164600' } }] } })
    if (url.includes('submissions')) return send({ name: 'SAP SE', sic: '7372' })
    if (url.includes('companyfacts')) return send({ facts: { dei: {} } })
    if (url.includes('EXR/')) return send(csv(['x,D,USD,2026-12-09,1.25']))
    if (url.includes('YC/')) return send('KEY,DATA_TYPE_FM,TIME_PERIOD,OBS_VALUE\nx,SR_10Y,2026-12-09,2.5')
    if (url.includes('HICP/') || url.includes('FM/')) return send('')
    throw new Error('unexpected request ' + url)
  })
  const { o } = opts({ secCache: { read: async () => null, write: async (k) => void written.push(k) } })
  const d = ownDeps(o, ALONE)
  const c = await d.company('SAP.DE')
  assert.ok(!('reason' in c) && c.cik === '0001000184' && c.name === 'SAP SE')
  assert.ok(written.includes('isins-SAP.DE') && written.includes('sub-0001000184'), 'the SEC answers go into the phone cache')
  assert.ok(urls.some((u) => u.includes('wikidata') && u.includes('"SAP"')), 'the ISIN comes from Wikidata')
  const fx = await d.fx('USD', 'EUR', '2026-12-10')
  assert.ok('rate' in fx && Math.abs(fx.rate - 0.8) < 1e-9)
  // Noon in New York on 2026-12-10: the curve of the day before counts.
  const ty = await d.tenYear(Date.UTC(2026, 11, 10, 17) / 1000, 'EUR')
  assert.ok('pct' in ty && ty.pct === 2.5)
  assert.ok(urls.some((u) => u.includes('data-api.ecb.europa.eu')))
  assert.ok(written.includes('ecb-curve-2026-12'), 'the rates go into the phone cache (one file per month)')
  assert.ok(!urls.some((u) => u.includes('deutsche-boerse')))
})

test('own run on the phone: a .DE/.F line maps only through a German ISIN (no Xetra list to see the line\'s own ISIN)', async () => {
  const send = (body: unknown): HttpRes => ({ status: 200, ok: true, json: async () => body, text: async () => JSON.stringify(body), setCookies: [] })
  setHttp(async (raw) => {
    const url = decodeURIComponent(raw)
    if (url.includes('deutsche-boerse')) throw new Error('the phone must not load the Xetra list')
    // AHLA on Xetra is Alibaba's receipt line; Wikidata only knows the company's ISINs.
    if (url.includes('wikidata') && url.includes('P5531')) return send({ results: { bindings: [{ cik: { value: '1577552' }, label: { value: 'Alibaba Group' } }] } })
    if (url.includes('wikidata')) return send({ results: { bindings: [{ isin: { value: 'KYG017191142' } }, { isin: { value: 'US01609W1027' } }] } })
    if (url.includes('submissions')) return send({ name: 'Alibaba Group Holding Ltd', sic: '5961' })
    if (url.includes('companyfacts')) return send({ facts: { dei: {} } })
    throw new Error('unexpected request ' + url)
  })
  const disk = new Map<string, { savedAt: number; body: string }>()
  const { o } = opts({ secCache: { read: async (k) => disk.get(k) ?? null, write: async (k, b) => void disk.set(k, { savedAt: Date.now(), body: b }) } })
  const gap = { what: t('Firmendaten'), reason: t('Firmendaten am Handy für diese Zeile nicht sicher zuzuordnen') }
  for (const symbol of ['AHLA.DE', 'AHLA.DE', 'AHLA.F']) assert.deepEqual(await ownDeps(o, ALONE).company(symbol), gap, symbol)
  assert.ok(disk.has('isins-AHLA.DE'), 'the second AHLA.DE run read the kept ISINs')
})

test('own run on the phone: the candidates for similar companies go through the phone cache, with a time limit', async () => {
  const send = (body: unknown): HttpRes => ({ status: 200, ok: true, json: async () => body, text: async () => JSON.stringify(body), setCookies: [] })
  setHttp(async (url) => {
    if (url.includes('company_tickers')) return send({ 0: { cik_str: 320193, ticker: 'AAPL', title: 'Apple' } })
    if (url.includes('/frames/')) return send({ data: [{ cik: 320193, val: 4e11, end: '2025-09-27' }] })
    throw new Error('unexpected request ' + url)
  })
  const written: string[] = []
  const { o } = opts({ secCache: { read: async () => null, write: async (k) => void written.push(k) } })
  const d = ownDeps(o, ALONE)
  assert.deepEqual(await d.candidates(3571, 2025, 4e11), [{ cik: '0000320193', symbol: 'AAPL', sic: 3571, revenue: 4e11, end: '2025-09-27' }])
  assert.ok(written.includes('frames-Revenues-2025'), written.join())
  assert.equal(d.peerLimitMs, 60_000)
})

test('ownPeers: crypto and nonsense are a gap without any request; the list is checked before the SEC is asked', async () => {
  setHttp(async (url) => {
    throw new Error('unexpected request ' + url)
  })
  const { o } = opts()
  for (const symbol of ['BTCUSDT', 'x y', 5, null]) {
    const r = await ownPeers(symbol, o)
    assert.ok('reason' in r && 'what' in r, String(symbol))
  }
})

test('ownDeps: the SEC insiders go through the phone cache; a .DE line needs no sure listing, insiders belong to the firm', async () => {
  const send = (body: unknown): HttpRes => ({ status: 200, ok: true, json: async () => body, text: async () => JSON.stringify(body), setCookies: [] })
  const lists: string[] = []
  setHttp(async (raw) => {
    const url = decodeURIComponent(raw)
    if (url.includes('deutsche-boerse')) throw new Error('the phone must not load the Xetra list')
    if (url.includes('wikidata') && url.includes('P5531')) return send({ results: { bindings: [{ cik: { value: '1577552' }, label: { value: 'Alibaba Group' } }] } })
    if (url.includes('wikidata')) return send({ results: { bindings: [{ isin: { value: 'US01609W1027' } }] } })
    if (url.includes('submissions')) {
      lists.push(url)
      return send({ name: 'Alibaba Group Holding Ltd', filings: { recent: { form: [], filingDate: [], accessionNumber: [], primaryDocument: [] }, files: [] } })
    }
    throw new Error('unexpected request ' + url)
  })
  const disk = new Map<string, { savedAt: number; body: string }>()
  const { o } = opts({ secCache: { read: async (k) => disk.get(k) ?? null, write: async (k, b) => void disk.set(k, { savedAt: Date.now(), body: b }) } })
  // The firm is found and asked; it just never reported insiders.
  assert.deepEqual(await ownDeps(o, ALONE).insider('AHLA.DE', NOW / 1000), { what: t('Insider'), reason: t('Keine Insider-Meldungen dieser Firma bei der SEC gefunden') })
  assert.equal(lists.length, 1)
  assert.ok(disk.has('sub-0001577552'))
})

// ---- The book without a PC: settling and lessons ----

const RATING: RunRequest = { ...req, method: 'rating', followUp: false }
const DAY = 86400
const LATER = NOW + 40 * DAY * 1000
/** Prices up to LATER. */
const later = async (s: string) => daily(s, 340)
const old = (k: number, over: Partial<BookEntry> = {}): BookEntry => ({
  id: `2026-11-0${k}_${k}`, book: 'live', symbol: 'ETHUSDT', asOf: NOW / 1000 - 30 * DAY, decidedAt: NOW - 30 * DAY * 1000, baseTime: NOW / 1000 - 30 * DAY, timeZone: 'UTC',
  rating: 'Buy', draft: null, horizon: 'MEDIUM', reason: 'Trend intact', provider: 'anthropic', model: 'm', source: 'Binance',
  bench: 'BTCUSDT', benchSource: 'Binance', basis: { methods: ['technical'], parts: [], version: 2 }, appVersion: '1', ...over
})
const report = () => [ok(DRAFT), ok(COUNTER), ok(FINAL)]
const side = (over: Partial<PcSide> = {}): PcSide => ({ ...ALONE, pcId: 'A', ...over })
const NO_DATA = { entries: [], settled: [], dropped: [], lessons: {} }

test('without a PC: key set, rating, app restarted, 20 trading days later the book is settled and one lesson is asked with the phone key', async () => {
  const secure = new Map<string, string>()
  const keys = createPhoneKeys({
    secureGet: async ({ name }) => ({ value: secure.get(name) ?? null }),
    secureSet: async ({ name, value }) => void secure.set(name, value),
    secureRemove: async ({ name }) => void secure.delete(name)
  })
  const disk = new Map<string, string>()
  // A new store on the same files, as after a start of the app; the key as api.ts reads it.
  const started = () => opts({ key: async (p) => secure.get(`ai-${p}`) ?? null }, createOwnStore(memFiles(disk)))
  await assert.rejects(runOwn(RATING, started().o, deps()), /API-Key|API key/)
  await keys.set('anthropic', 'test-key')
  answers = report()
  const a = await runOwn(RATING, started().o, deps())
  assert.equal(calls.length, 3)
  const { o } = started()
  assert.deepEqual((await o.store.list('ETHUSDT')).map((x) => x.id), [a.id])
  const before = await ownBook(o, 'live')
  assert.deepEqual([before.entries.map((e) => e.id), before.settled], [[a.id], []])
  const sent: HttpInit[] = []
  answers = [async (_u, init) => (sent.push(init), ok('The trend held.')), ...report()]
  await runOwn(RATING, o, deps({ daily: later, now: () => LATER }))
  assert.equal(calls.length, 7)
  assert.equal(sent[0].headers?.['x-api-key'], 'test-key')
  assert.match(sent[0].body!, /Write 2 to 4 sentences/)
  const b = await ownBook(o, 'live')
  assert.deepEqual(b.settled.filter((s) => s.id === a.id).map((s) => s.h).sort(), [20, 5])
  assert.equal(b.lessons[a.id].text, 'The trend held.')
  assert.equal(b.rows.reduce((n, r) => n + r.n20, 0), 1)
  // Kept on disk: the next rating pays for no second lesson about the same result.
  answers = report()
  await runOwn(RATING, started().o, deps({ daily: later, now: () => LATER + 1000 }))
  assert.equal(calls.length, 10)
  assert.ok(![...disk.values()].some((s) => s.includes('test-key')), 'the key is in no file')
})

test('an entry the PC has costs no lesson call and is not settled by the phone', async () => {
  const { o } = opts({ side: async () => side({ taken: new Set([old(2).id]) }) })
  const b = o.store.book('live')
  for (const k of [1, 2]) await b.add(old(k))
  await b.setPc('A', { ...NO_DATA, entries: [old(1)] })
  answers = report()
  await runOwn(RATING, o, deps())
  assert.equal(calls.length, 3)
  await ownSettle(o, 'live', deps())
  assert.ok(!/settled|dropped/.test(await b.ownText()))
})

test('entries from a PC backup are settled, but no lesson about them is paid for', async () => {
  const { o } = opts()
  const b = o.store.book('live')
  await b.addText(JSON.stringify({ entry: old(1) }) + '\n', 'backup')
  await b.add(old(2))
  answers = [ok('The trend held.'), ...report()]
  await runOwn(RATING, o, deps())
  assert.equal(calls.length, 4)
  const v = await ownBook(o, 'live')
  assert.deepEqual(Object.keys(v.lessons), [old(2).id])
  assert.deepEqual([...new Set(v.settled.map((s) => s.id))].sort(), [old(1).id, old(2).id])
})

test('an entry the PC takes while the run is under way costs no lesson call', async () => {
  let asked = 0
  const { o } = opts({ side: async () => side(asked++ ? { taken: new Set([old(1).id]) } : {}) })
  await o.store.book('live').add(old(1))
  answers = report()
  await runOwn(RATING, o, deps())
  assert.equal(calls.length, 3)
})

test('unknown what the PC has: no paid run starts', async () => {
  const { o, screen } = opts({ side: async () => { throw new Error('io') } })
  await assert.rejects(runOwn(RATING, o, deps()), /io/)
  assert.deepEqual([calls, screen], [[], []])
})

test('offline: ownSettle keeps every entry open and returns the book', async () => {
  const { o } = opts()
  for (const k of [1, 2]) await o.store.book('live').add(old(k))
  // Long past the moment entries are given up.
  const v = await ownSettle(o, 'live', deps({ daily: async () => ({ what: 'Kurse', reason: 'offline' }), now: () => NOW + 400 * DAY * 1000 }))
  assert.deepEqual([v.entries.length, v.settled, v.dropped], [2, [], []])
})

const answer = (body: unknown, status = 200): HttpRes => ({ status, ok: status < 300, json: async () => body, text: async () => JSON.stringify(body), setCookies: [] })
// The daily bars as each source sends them.
const binanceBars = (s: string) => answer(daily(s).candles.map((c) => [c.time * 1000, c.open, c.high, c.low, c.close, c.volume]))
const alpacaBars = (s: string) => answer({ bars: { [s]: daily(s).candles.map((c) => ({ t: new Date(c.time * 1000).toISOString(), o: c.open, h: c.high, l: c.low, c: c.close, v: c.volume })).reverse() } })
const columns = (s: string) => {
  const cs = daily(s).candles
  return { open: cs.map((c) => c.open), high: cs.map((c) => c.high), low: cs.map((c) => c.low), close: cs.map((c) => c.close), volume: cs.map((c) => c.volume) }
}
const yahooBars = (s: string) => answer({ chart: { result: [{ meta: { currency: 'USD', exchangeTimezoneName: 'America/New_York', regularMarketPrice: 1 }, timestamp: daily(s).candles.map((c) => c.time), indicators: { quote: [columns(s)] } }] } })
const finnhubBars = (s: string) => {
  const c = columns(s)
  return answer({ s: 'ok', t: daily(s).candles.map((x) => x.time), o: c.open, h: c.high, l: c.low, c: c.close, v: c.volume })
}

/** Settles two entries long past their give-up time: the source sends the first value and answers the second with `bad`. */
async function settleTwo(source: 'Binance' | 'Alpaca' | 'Yahoo' | 'Finnhub', bad: () => HttpRes, instead: () => HttpRes = bad) {
  const [good, lost] = source === 'Binance' ? ['ETHUSDT', 'SOLUSDT'] : ['AAPL', 'MSFT']
  const { o } = opts({ finnhub: () => (source === 'Finnhub' ? 'fhkey' : '') })
  const alone = { source, bench: null, benchSource: null }
  await o.store.book('live').add(old(1, { ...alone, symbol: good }))
  await o.store.book('live').add(old(2, { ...alone, symbol: lost }))
  setStockSource(source === 'Alpaca' ? 'alpaca' : 'yahoo')
  useAlpacaKeyStore(() => ({ id: 'TESTID', secret: 'TESTSECRET' }), async () => {})
  setHttp(async (url) => {
    const isLost = url.includes(lost)
    if (url.includes('binance')) return isLost ? bad() : binanceBars(good)
    if (url.includes('alpaca')) return isLost ? bad() : alpacaBars(good)
    if (url.includes('finnhub')) return isLost ? bad() : finnhubBars(good)
    if (url.includes('yahoo')) return isLost ? instead() : yahooBars(good)
    throw new Error('unexpected request ' + url)
  })
  try {
    const v = await ownSettle(o, 'live', { now: () => NOW + 400 * DAY * 1000 })
    assert.deepEqual(v.settled.map((s) => [s.id, s.h]), [[old(1).id, 5], [old(1).id, 20]], source + ': the value that loaded is settled')
    return v.dropped.map((d) => d.id)
  } finally {
    setStockSource('none')
    useAlpacaKeyStore(() => null, async () => {})
  }
}
const throws = (name: string, message = 'Keine Internetverbindung') => (): HttpRes => { throw Object.assign(new Error(message), { name }) }

test('the network drops half way, or the source is disturbed: an overdue entry stays open', async () => {
  const troubles: [string, () => HttpRes][] = [
    ['offline', throws('TypeError')],
    ['timeout', throws('TimeoutError')],
    ['aborted', throws('AbortError')],
    ['429', () => answer({}, 429)],
    ['500', () => answer({}, 500)],
    ['blocked', () => answer({}, 403)],
    ['a login page of a hotspot', () => ({ ...answer({}), json: async () => JSON.parse('<html>') })]
  ]
  const lost: string[] = []
  const check = async (name: string, dropped: Promise<string[]>) => void ((await dropped).length && lost.push(name))
  for (const source of ['Binance', 'Alpaca', 'Yahoo'] as const) for (const [name, bad] of troubles) await check(`${source}: ${name}`, settleTwo(source, bad))
  // Finnhub's failure is swallowed: Yahoo's prices, or its "not found", say nothing about Finnhub.
  for (const [name, bad] of troubles.filter(([n]) => n !== 'blocked')) {
    await check(`Finnhub: ${name}, Yahoo instead`, settleTwo('Finnhub', bad, () => yahooBars('MSFT')))
    await check(`Finnhub: ${name}, unknown to Yahoo`, settleTwo('Finnhub', bad, () => answer({}, 404)))
  }
  assert.deepEqual(lost, [])
})

test('an index without an answer keeps the overdue entry open', async () => {
  for (const [status, dropped] of [[429, 0], [400, 2]]) {
    const { o } = opts()
    await o.store.book('live').add(old(1))
    setHttp(async (url) => (url.includes('BTCUSDT') ? answer({}, status) : binanceBars('ETHUSDT')))
    assert.equal((await ownSettle(o, 'live', { now: () => NOW + 400 * DAY * 1000 })).dropped.length, dropped, String(status))
  }
})

test('a value its source answered for but no longer has is given up once overdue', async () => {
  const twice = [old(2).id, old(2).id]
  assert.deepEqual(await settleTwo('Binance', () => answer({ code: -1121 }, 400)), twice)
  assert.deepEqual(await settleTwo('Yahoo', () => answer({}, 404)), twice)
  assert.deepEqual(await settleTwo('Yahoo', () => answer({ chart: { result: null } })), twice)
  assert.deepEqual(await settleTwo('Alpaca', () => answer({ bars: {} })), twice)
  // Finnhub's "no data" is an answer, whatever Yahoo says instead.
  assert.deepEqual(await settleTwo('Finnhub', () => answer({ s: 'no_data' }), () => answer({}, 404)), twice)
  assert.deepEqual(await settleTwo('Finnhub', () => answer({ s: 'no_data' }), () => yahooBars('MSFT')), twice)
})

test('a full disk on the finished run: token sentence, no book entry, the next run may start', async () => {
  const f = memFiles()
  let full = false
  const store = createOwnStore({ ...f, write: async (p, s) => (full ? Promise.reject(new Error('disk full')) : f.write(p, s)) })
  const { o } = opts({}, store)
  answers = [ok(DRAFT), ok(COUNTER), async () => ((full = true), ok(FINAL))]
  await assert.rejects(runOwn(RATING, o, deps()), (e: Error) => /disk full/.test(e.message) && /Tokens|tokens/.test(e.message))
  full = false
  assert.deepEqual((await ownBook(o, 'live')).entries, [])
  answers = report()
  const a = await runOwn(RATING, opts({}, store).o, deps({ now: () => NOW + 1000 }))
  assert.deepEqual((await ownBook(o, 'live')).entries.map((e) => e.id), [a.id])
})

test('storage that cannot be read, or is full from the start: no paid request, and a run works once it does again', async () => {
  const f = memFiles()
  let bad: 'read' | 'write' | null = null
  const io = (kind: typeof bad) => (bad === kind ? Promise.reject(new Error('io')) : null)
  const store = createOwnStore({ ...f, read: async (p) => (await io('read'), f.read(p)), write: async (p, s) => (await io('write'), f.write(p, s)) })
  for (bad of ['read', 'write'] as const) {
    const { o, screen } = opts({}, store)
    await assert.rejects(runOwn(RATING, o, deps()), (e: Error) => /nicht gestartet|not started/.test(e.message) && !/Tokens|tokens/.test(e.message))
    assert.deepEqual([calls, screen], [[], []])
  }
  bad = null
  answers = report()
  await runOwn(RATING, opts({}, store).o, deps())
  assert.equal((await store.ownIds()).length, 1)
})

test('a disk without room for a run: no paid request, and the trial leaves nothing; one that cannot be deleted stops no run', async () => {
  const disk = new Map<string, string>()
  const f = memFiles(disk)
  let room = 400_000
  // As a full disk does it: what fits is written, then it fails.
  const store = createOwnStore({ ...f, write: async (p, s) => (await f.write(p, s.slice(0, room)), s.length > room ? Promise.reject(new Error('ENOSPC')) : undefined) })
  await assert.rejects(runOwn(RATING, opts({}, store).o, deps()), /ENOSPC/)
  assert.deepEqual([calls, [...disk.keys()]], [[], []])
  room = Infinity
  const stuck = createOwnStore({ ...f, remove: async () => { throw new Error('io') } })
  for (let i = 0; i < 2; i++) {
    answers = report()
    await runOwn(RATING, opts({}, stuck).o, deps({ now: () => NOW + i * 1000 }))
  }
  // The rest of a trial is no run and in no backup.
  const { ids, whole } = await createOwnStore(f).backup.ids()
  assert.deepEqual([ids.length, whole, (await stuck.list('ETHUSDT')).length], [2, true, 2])
})

test('the providers a run was started with are kept, per provider; a refused start counts for none', async () => {
  const disk = new Map<string, string>()
  const store = createOwnStore(memFiles(disk))
  const { o } = opts({ key: async (p) => (p === 'openai' ? null : 'test-key') }, store)
  await assert.rejects(runOwn({ ...req, provider: 'openai' }, o, deps()))
  assert.deepEqual(await store.asked(), [])
  for (const provider of ['anthropic', 'deepseek', 'anthropic']) {
    answers = [fail]
    await runOwn({ ...req, followUp: false, provider } as RunRequest, o, deps()).catch(() => {})
  }
  assert.deepEqual(await createOwnStore(memFiles(disk)).asked(), ['anthropic', 'deepseek'])
})

test('noSource names open entries whose source the phone no longer uses, those of the PC included', async () => {
  const { o } = opts({ side: async () => side() })
  const b = o.store.book('live')
  const stock = { symbol: 'AAPL', source: 'Alpaca', bench: null, benchSource: null }
  await b.add(old(1))
  for (const k of [2, 3, 4]) await b.add(old(k, stock))
  // Closed by hand: waits for no source. One the PC has: the paired phone uses the PC's sources.
  await b.giveUp(old(3).id, NOW / 1000 + 400 * DAY)
  await b.setPc('A', { ...NO_DATA, entries: [old(4, stock)] })
  try {
    setStockSource('yahoo')
    assert.deepEqual((await ownBook(o, 'live')).noSource?.sort(), [old(2).id, old(4).id])
    setStockSource('alpaca')
    assert.deepEqual((await ownBook(o, 'live')).noSource, [])
  } finally {
    setStockSource('none')
  }
})

test('openStock counts open stock entries only, no crypto, no settled ones', async () => {
  const { o } = opts()
  const stock = { symbol: 'AAPL', source: 'Alpaca', bench: null, benchSource: null }
  await o.store.book('live').add(old(1))
  for (const k of [2, 3]) await o.store.book('live').add(old(k, stock))
  await o.store.book('test').add(old(4, { ...stock, book: 'test' }))
  const { book } = o.store.book('live').forRun(ALONE)
  for (const h of [5, 20] as const) await book.settle(old(3).id, h, { id: old(3).id, h, entryTime: 1, entry: 100, exitTime: 2, exit: 101, ret: 1, benchRet: null, excess: null })
  assert.equal(await openStock(o), 2)
})

test('the 51st run without a PC starts', async () => {
  const { o } = opts()
  for (let i = 0; i < 51; i++) {
    answers = [ok('Der Kurs ist da.')]
    await runOwn({ ...req, followUp: false }, o, deps({ now: () => NOW + i * 1000 }))
  }
  assert.equal((await o.store.ownIds()).length, 51)
})

test('an import or a pairing keeps runs out before any paid request; a run under way keeps them out', async () => {
  const { o } = opts()
  const release = holdRuns('import')
  const pairing = holdRuns('pairing')
  assert.ok(release && pairing)
  await assert.rejects(runOwn({ ...req }, o, deps()), /^Error: import$/)
  release()
  // The other one still holds.
  await assert.rejects(runOwn({ ...req }, o, deps()), /^Error: pairing$/)
  assert.equal(calls.length, 0)
  pairing()
  let answer!: (r: HttpRes) => void
  answers = [() => new Promise((r) => (answer = r))]
  const run = runOwn({ ...req, followUp: false }, o, deps())
  await sentCalls(1)
  assert.equal(holdRuns('import'), null)
  answer(ok('Text.'))
  await run
  holdRuns('import')!()
})
