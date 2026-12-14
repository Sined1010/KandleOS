import { test, beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import { setHttp, type HttpInit, type HttpRes } from '../data/http.ts'
import type { Daily } from '../shared/analysis/asof.ts'
import type { RunRequest, Step } from '../main/analysisRun.ts'
import type { Files } from './storeFile.ts'
import { createOwnStore, OUTBOX_MAX, type OwnStore } from './ownStore.ts'
import { ownBook, ownCoverage, ownDeps, ownGiveUp, ownList, ownListFolder, runOwn, type OwnOpts } from './ownRun.ts'

;(globalThis as { __APP_VERSION__?: string }).__APP_VERSION__ = '0.0.0-test'

function memFiles(): Files {
  const disk = new Map<string, string>()
  return {
    read: async (p) => disk.get(p) ?? null,
    write: async (p, s) => void disk.set(p, s),
    rename: async (a, b) => {
      const s = disk.get(a)
      if (s === undefined) throw new Error('missing ' + a)
      disk.delete(a)
      disk.set(b, s)
    },
    remove: async (p) => void disk.delete(p)
  }
}

const NOW = Date.UTC(2026, 11, 10, 12)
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

function opts(over: Partial<OwnOpts> = {}, store: OwnStore = createOwnStore(memFiles(), () => NOW)) {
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
    ...over
  }
  return { o, steps, screen }
}
// The own deps with the prices from memory instead of the sources.
const deps = (o: OwnOpts, over = {}) => ({ ...ownDeps(o), daily: async (s: string) => daily(s), now: () => NOW, ...over })

const req: RunRequest = { method: 'technical', symbols: ['ETHUSDT'], provider: 'anthropic', model: 'claude-test' }

test('runOwn refuses before any model call: local provider, server address, past cut-off, scenarios, no key', async () => {
  const cases: [Record<string, unknown>, RegExp][] = [
    [{ provider: 'ollama' }, /Nur mit dem PC möglich|Only possible with the PC/],
    [{ provider: 'lmstudio' }, /Nur mit dem PC möglich|Only possible with the PC/],
    [{ serverUrl: 'http://localhost:1234' }, /Nur mit dem PC möglich|Only possible with the PC/],
    [{ book: 'replay', asOf: 1_700_000_000 }, /Nur mit dem PC möglich|Only possible with the PC/],
    [{ method: 'scenarios' }, /Nur mit dem PC möglich|Only possible with the PC/],
    [{ provider: 'openai' }, /API-Key|API key/]
  ]
  for (const [over, re] of cases) {
    const { o, screen } = opts()
    await assert.rejects(runOwn({ ...req, ...over } as RunRequest, o, deps(o)), re)
    assert.deepEqual(calls, [])
    assert.deepEqual(screen, [])
  }
})

test('runOwn refuses with a full outbox', async () => {
  const store = { ...createOwnStore(memFiles()), outboxCount: async () => OUTBOX_MAX }
  const { o, screen } = opts({}, store)
  await assert.rejects(runOwn(req, o, deps(o)), /(Erst mit dem PC verbinden|Connect to the PC first): 50 /)
  assert.deepEqual(calls, [])
  assert.deepEqual(screen, [])
})

test('a second run while the first one runs is refused; the first one keeps the screen on', async () => {
  let release!: () => void
  const parked = new Promise<void>((r) => (release = r))
  const first = opts()
  const run1 = runOwn(req, first.o, deps(first.o, { daily: async (s: string) => (await parked, daily(s)) }))
  const second = opts()
  await assert.rejects(runOwn(req, second.o, deps(second.o)), /Es läuft bereits eine Analyse|An analysis is already running/)
  assert.deepEqual(calls, [])
  assert.deepEqual(second.screen, [])
  answers = [ok('DONE'), ok('Der Kurs ist da.')]
  release()
  await run1
  assert.deepEqual(first.screen, [true, false])
  // Over: the next run may start.
  const third = opts()
  answers = [ok('DONE'), ok('Der Kurs ist da.')]
  await runOwn(req, third.o, deps(third.o))
})

test('a failing second call names the tokens the first one used', async () => {
  const { o, screen } = opts()
  answers = [ok('DONE', 111, 22), fail]
  await assert.rejects(runOwn(req, o, deps(o)), (e: Error) => /HTTP 500/.test(e.message) && /(Tokens already used \(billed\): 111 in, 22 out|Bereits verbrauchte Tokens \(werden berechnet\): 111 ein, 22 aus)/.test(e.message) && !/test-key/.test(e.message))
  assert.equal(calls.length, 2)
  assert.deepEqual(o.used, { in: 111, out: 22 })
  assert.deepEqual(screen, [true, false])
})

test('a failure before any model call adds no token sentence; keepScreenOn errors never stop the run', async () => {
  const { o } = opts({ screen: async () => { throw new Error('no plugin') } })
  await assert.rejects(runOwn(req, o, deps(o, { daily: async () => ({ what: 'Kurse', reason: 'down' }) })), (e: Error) => /down/.test(e.message) && !/Tokens/.test(e.message))
  const ok2 = opts({ screen: async () => { throw new Error('no plugin') } })
  answers = [ok('DONE'), ok('Der Kurs ist da.')]
  assert.equal((await runOwn(req, ok2.o, deps(ok2.o))).method, 'technical')
})

const DRAFT = 'Draft without figures.\n\nKANDLEOS-RATING: Hold; HORIZON: MEDIUM\nKANDLEOS-REASON: Trend weak.'
const COUNTER = 'The case against.\n\nKANDLEOS-RATING: Underweight; HORIZON: SHORT\nKANDLEOS-REASON: The risks weigh more.'

test('a rating on the phone is listed, waits in the outbox and adds its entry to the own live lines', async () => {
  const { o, steps, screen } = opts()
  answers = [ok(DRAFT, 10, 20), ok(COUNTER, 30, 40)]
  const a = await runOwn({ ...req, method: 'rating', followUp: false }, o, deps(o))
  assert.equal(calls.length, 2)
  assert.ok(calls.every((u) => u.startsWith('https://api.anthropic.com/')))
  assert.equal(a.rating?.final, 'Underweight')
  assert.equal(a.bookEntry, true)
  assert.equal(a.appVersion, '0.0.0-test')
  assert.ok(!steps.includes('settle') && !steps.includes('lessons'))
  assert.ok(a.sheet.gaps.some((g) => /Nur mit dem PC möglich|Only possible with the PC/.test(g.reason)))
  assert.deepEqual(o.used, { in: 40, out: 60 })
  assert.deepEqual(screen, [true, false])
  assert.deepEqual((await ownList(o.store, 'ETHUSDT')).map((x) => x.id), [a.id])
  const pending = await o.store.pending()
  assert.deepEqual(pending.runs.map((x) => x.id), [a.id])
  assert.match(pending.books.live, new RegExp(a.id))
  assert.equal(pending.books.test, '')
  const view = await ownBook(o.store, 'live')
  assert.deepEqual(view.entries.map((e) => e.id), [a.id])
  assert.equal(view.rows.length, 1)
  // Nothing past its expected end yet: nothing to give up.
  const base = view.entries[0].baseTime
  assert.equal(await ownGiveUp(o.store, 'live', a.id, base + 86400), false)
  // Given up on the phone: the give-up line waits in the outbox too.
  assert.equal(await ownGiveUp(o.store, 'live', a.id, base + 400 * 86400), true)
  assert.equal((await ownBook(o.store, 'live')).dropped.length, 2)
  assert.equal(await ownGiveUp(o.store, 'live', '../x'), false)
})

test('lists and book views refuse odd names and kinds', async () => {
  const { o } = opts()
  assert.deepEqual(await ownList(o.store, '../x'), [])
  assert.deepEqual(await ownListFolder(o.store, '../x'), [])
  assert.deepEqual(await ownListFolder(o.store, '12345678-1234-1234-1234-123456789abc'), [])
  assert.deepEqual((await ownBook(o.store, 'replay')).entries, [])
})

test('ownDeps: tools only for cloud providers, no forecast, no FRED, never writes the book', async () => {
  const { o } = opts()
  const d = ownDeps(o)
  assert.equal(d.writesBook, false)
  assert.equal(await d.modelReady(), false)
  assert.equal(await d.record('x'), null)
  await assert.rejects(d.forecast([], []))
  assert.deepEqual(await d.canUseTools('anthropic', 'm'), { ok: true })
  assert.equal((await d.canUseTools('ollama', 'm')).ok, false)
  const rate = await d.riskFree(1_700_000_000)
  assert.ok('reason' in rate)
  assert.deepEqual(calls, [])
})

test('ownDeps: the SEC data with the app version as User-Agent, cached in the phone\'s own cache', async () => {
  const keys: string[] = []
  const agents = new Set<string>()
  const { o } = opts({ secCache: { read: async () => null, write: async (k) => void keys.push(k) } })
  const json = (body: unknown): HttpRes => ({ status: 200, ok: true, json: async () => body, text: async () => JSON.stringify(body), setCookies: [] })
  const seen = (r: HttpRes) => (_url: string, init: HttpInit) => (agents.add(init.headers?.['User-Agent'] ?? ''), Promise.resolve(r))
  answers = [seen(json({ 0: { cik_str: 789019, ticker: 'MSFT' } })), seen(json({ name: 'MICROSOFT CORP', sic: '7372' })), seen(json({ facts: {} }))]
  const c = await ownDeps(o).company('MSFT')
  assert.ok(!('reason' in c))
  assert.deepEqual([...agents], ['KandleOS/0.0.0-test (contact@example.com)'])
  assert.equal(keys.length, 3)
  assert.ok(keys.includes('tickers'))
  // The Treasury gets the same app version.
  agents.clear()
  answers = [seen({ ...json({}), text: async () => '<feed></feed>' }), seen({ ...json({}), text: async () => '<feed></feed>' })]
  await ownDeps(o).tenYear(Date.UTC(2024, 5, 4, 16) / 1000)
  assert.deepEqual([...agents], ['KandleOS/0.0.0-test (contact@example.com)'])
})

test('ownCoverage: no model and no FRED; the forecast row says it needs the PC', () => {
  const rows = ownCoverage('rating', ['ETHUSDT'], { source: null, yahooExtra: false, hasFinnhub: false })
  const forecast = rows.find((r) => r.part === 'forecast')
  assert.equal(forecast?.state, 'none')
  assert.match(forecast?.reason ?? '', /Kurs-Szenarien nur mit dem PC|Price scenarios only with the PC/)
  assert.equal(rows.find((r) => r.part === 'riskFree')?.state, 'none')
})

test('an outbox error after a finished run fails with the token sentence', async () => {
  const store = { ...createOwnStore(memFiles(), () => NOW), saveRun: async () => { throw new Error('disk full') } } as OwnStore
  const { o } = opts({}, store)
  answers = [ok('DONE'), ok('Der Kurs ist da.')]
  await assert.rejects(runOwn(req, o, deps(o)), (e: Error) => /disk full/.test(e.message) && /Tokens|tokens/.test(e.message))
})
