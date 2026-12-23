import { test, beforeEach } from 'node:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import assert from 'node:assert/strict'
import { setHttp, type HttpInit, type HttpRes } from '../data/http.ts'
import type { Daily } from '../shared/analysis/asof.ts'
import type { RunRequest, Step } from '../main/analysisRun.ts'
import type { Files } from './storeFile.ts'
import { createOwnStore, OUTBOX_MAX, type OwnStore } from './ownStore.ts'
import { setStockSource } from '../data/stocks.ts'
import { t } from '../shared/i18n.ts'
import { ownBook, ownCoverage, ownDeps, ownGiveUp, ownList, ownListFolder, ownPeers, runOwn, type OwnOpts } from './ownRun.ts'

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
// No rates either: their requests would take the model's answers from the fake.
const deps = (o: OwnOpts, over = {}) => ({ ...ownDeps(o), daily: async (s: string) => daily(s), rates: async () => ({ what: 'Zinslage', reason: 'off' }), now: () => NOW, ...over })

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
const FINAL = 'Final report.\n\nKANDLEOS-RATING: Underweight; HORIZON: SHORT\nKANDLEOS-REASON: The risks weigh more.'

test('a rating on the phone is listed, waits in the outbox and adds its entry to the own live lines', async () => {
  const { o, steps, screen } = opts()
  // Draft, counter-review and the final report, as on the PC.
  answers = [ok(DRAFT, 10, 20), ok(COUNTER, 30, 40), ok(FINAL, 5, 6)]
  const a = await runOwn({ ...req, method: 'rating', followUp: false }, o, deps(o))
  assert.equal(calls.length, 3)
  assert.ok(calls.every((u) => u.startsWith('https://api.anthropic.com/')))
  assert.equal(a.rating?.final, 'Underweight')
  assert.equal(a.rating?.counter, 'Underweight')
  assert.equal(a.draftReport, 'Draft without figures.')
  assert.equal(a.bookEntry, true)
  assert.equal(a.appVersion, '0.0.0-test')
  assert.ok(!steps.includes('settle') && !steps.includes('lessons'))
  assert.ok(a.sheet.gaps.some((g) => /Nur mit dem PC möglich|Only possible with the PC/.test(g.reason)))
  assert.deepEqual(o.used, { in: 45, out: 66 })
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

test('a quarterly review runs on the phone with its own deps: one model call, no rate, no market cap', async () => {
  const aapl = JSON.parse(readFileSync(join(import.meta.dirname, '../shared/sec/testdata/quarter/aapl.json'), 'utf8'))
  const { o } = opts()
  // Only the model call may leave: a rate, an exchange rate or a split would be an unexpected request.
  answers = [ok('Der Umsatz stieg.')]
  const a = await runOwn({ ...req, method: 'quarter', symbols: ['AAPL'] }, o, deps(o, { company: async () => aapl }))
  assert.equal(a.method, 'quarter')
  assert.equal(calls.length, 1)
  assert.ok(a.sheet.facts.length > 0)
  assert.ok(!a.sheet.facts.some((f) => f.label.startsWith(t('Börsenwert'))))
  assert.deepEqual((await o.store.pending()).runs.map((x) => x.id), [a.id])
})

test('ownRun filing ends with the gap "only with the PC" before any request', async () => {
  const { o } = opts()
  const d = ownDeps(o)
  const gap = { what: t('Risiken im Jahresbericht'), reason: t('Nur mit dem PC möglich') }
  assert.deepEqual(await d.risks('AAPL', NOW / 1000), gap)
  assert.deepEqual(await d.reasons('AAPL', '0000320193-26-000026', NOW / 1000), { what: t('Begründungen aus dem Lagebericht'), reason: t('Nur mit dem PC möglich') })
  await assert.rejects(runOwn({ ...req, method: 'filing', symbols: ['AAPL'] }, o, deps(o)), (e: Error) => e.message === `${gap.what}: ${gap.reason}`)
  assert.deepEqual(calls, [])
})

test('lists and book views refuse odd names and kinds', async () => {
  const { o } = opts()
  assert.deepEqual(await ownList(o.store, '../x'), [])
  assert.deepEqual(await ownListFolder(o.store, '../x'), [])
  assert.deepEqual(await ownListFolder(o.store, '12345678-1234-1234-1234-123456789abc'), [])
  assert.deepEqual((await ownBook(o.store, 'replay')).entries, [])
})

test('ownDeps: tools only for cloud providers, no forecast, never writes the book', async () => {
  const { o } = opts()
  const d = ownDeps(o)
  assert.equal(d.writesBook, false)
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
  const c = await ownDeps(o).company('MSFT')
  assert.ok(!('reason' in c))
  assert.deepEqual([...agents], ['KandleOS/0.0.0-test (contact@example.com)'])
  assert.equal(keys.length, 3)
  assert.ok(keys.includes('tickers'))
  // The Treasury gets the same app version.
  agents.clear()
  answers = [seen({ ...json({}), text: async () => '<feed></feed>' }), seen({ ...json({}), text: async () => '<feed></feed>' })]
  await ownDeps(o).tenYear(Date.UTC(2024, 5, 4, 16) / 1000, 'USD')
  assert.deepEqual([...agents], ['KandleOS/0.0.0-test (contact@example.com)'])
  // The rates too: the phone has a risk-free rate without any key.
  agents.clear()
  const urls: string[] = []
  setHttp(async (url, init) => (urls.push(url), seen({ ...json({}), text: async () => '<feed></feed>' })(url, init)))
  const rates = await ownDeps(o).rates(Date.UTC(2024, 5, 4, 16) / 1000, 'USD')
  assert.ok('reason' in rates, 'empty year files: a gap')
  assert.ok(urls.length > 0 && urls.every((u) => u.includes('home.treasury.gov')), urls.join())
  assert.deepEqual([...agents], ['KandleOS/0.0.0-test (contact@example.com)'])
})

test('ownDeps: the company description only with Yahoo as the source or extra, without a key', async () => {
  const { o } = opts()
  setStockSource('alpaca')
  assert.deepEqual(await ownDeps(o).description('MSFT'), { what: t('Firmenbeschreibung'), reason: t('Nur mit Yahoo als Kursquelle oder Ergänzung') })
  assert.deepEqual(calls, [])
  const send = (body: unknown, text = ''): HttpRes => ({ status: 200, ok: true, json: async () => body, text: async () => text, setCookies: [] })
  setHttp(async (url) => (url.includes('getcrumb') ? send({}, 'crumb123') : send({ quoteSummary: { result: [{ assetProfile: { longBusinessSummary: 'Software maker.' } }] } })))
  setStockSource('yahoo')
  try {
    assert.equal(await ownDeps(o).description('MSFT'), 'Software maker.')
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

test('an outbox error after a finished run fails with the token sentence', async () => {
  const store = { ...createOwnStore(memFiles(), () => NOW), saveRun: async () => { throw new Error('disk full') } } as OwnStore
  const { o } = opts({}, store)
  answers = [ok('DONE'), ok('Der Kurs ist da.')]
  await assert.rejects(runOwn(req, o, deps(o)), (e: Error) => /disk full/.test(e.message) && /Tokens|tokens/.test(e.message))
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
  const d = ownDeps(o)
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
  for (const symbol of ['AHLA.DE', 'AHLA.DE', 'AHLA.F']) assert.deepEqual(await ownDeps(o).company(symbol), gap, symbol)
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
  const d = ownDeps(o)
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
  assert.deepEqual(await ownDeps(o).insider('AHLA.DE', NOW / 1000), { what: t('Insider'), reason: t('Keine Insider-Meldungen dieser Firma bei der SEC gefunden') })
  assert.equal(lists.length, 1)
  assert.ok(disk.has('sub-0001577552'))
})
