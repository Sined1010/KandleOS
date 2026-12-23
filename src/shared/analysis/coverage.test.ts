import { test } from 'node:test'
import assert from 'node:assert/strict'
import { benchmarkFor, benchmarkReachable, commonBenchmark, coverageOf, secEligible, secHome } from './coverage.ts'
import { setLang } from '../i18n.ts'

test('benchmarkFor picks the index of the market', () => {
  assert.equal(benchmarkFor('AAPL'), 'SPY')
  assert.equal(benchmarkFor('BRK.B'), 'SPY')
  assert.equal(benchmarkFor('SPY'), null)
  assert.equal(benchmarkFor('SAP.DE'), '^GDAXI')
  assert.equal(benchmarkFor('BMW.F'), '^GDAXI')
  assert.equal(benchmarkFor('ETHUSDT'), 'BTCUSDT')
  assert.equal(benchmarkFor('BTCUSDT'), null)
  assert.equal(benchmarkFor('ETHBTC'), null)
  assert.equal(benchmarkFor('VOD.L'), null)
})

test('the DAX needs Yahoo', () => {
  assert.equal(benchmarkReachable('^GDAXI', { source: 'alpaca', yahooExtra: false }), false)
  assert.equal(benchmarkReachable('^GDAXI', { source: 'alpaca', yahooExtra: true }), true)
  assert.equal(benchmarkReachable('BTCUSDT', { source: 'none', yahooExtra: false }), true)
})

const ctx = { source: 'alpaca' as const, yahooExtra: false, hasFinnhub: false, hasModel: false }

test('a German share without Yahoo has no prices', () => {
  const rows = coverageOf('risk', ['SAP.DE'], ctx)
  assert.equal(rows.find((r) => r.part === 'candles')?.state, 'none')
  // The rate needs no key and no price source: the ending .DE is enough.
  assert.equal(rows.find((r) => r.part === 'riskFree')?.state, 'full')
})

test('rates: USD and EUR values are covered, a Swiss share has none and says why', () => {
  for (const s of ['AAPL', 'SAP.DE', 'ETHUSDT']) assert.equal(coverageOf('risk', [s], ctx).find((r) => r.part === 'riskFree')?.state, 'full', s)
  setLang('de')
  const row = coverageOf('rating', ['NESN.SW'], ctx).find((r) => r.part === 'riskFree')
  setLang('en')
  assert.deepEqual(row, { part: 'riskFree', state: 'none', reason: 'Kein Zins in dieser Währung' })
})

test('a crypto comparison is fully covered', () => {
  const rows = coverageOf('compare', ['ETHUSDT', 'SOLUSDT'], ctx)
  assert.ok(rows.filter((r) => r.part === 'candles').every((r) => r.state === 'full'))
  assert.equal(rows.find((r) => r.part === 'benchmark')?.state, 'full')
  assert.equal(rows.some((r) => r.part === 'events' || r.part === 'riskFree'), false)
})

test('US events without a Finnhub key are partial', () => {
  const rows = coverageOf('risk', ['AAPL'], ctx)
  assert.equal(rows.find((r) => r.part === 'events')?.state, 'partial')
  const row = (symbol: string, c: Parameters<typeof coverageOf>[2] = ctx) => coverageOf('risk', [symbol], c).find((r) => r.part === 'events')
  assert.deepEqual(row('AAPL', { ...ctx, hasFinnhub: true }), { part: 'events', state: 'full' })
  setLang('de')
  const reasons = ['AAPL', 'SAP.DE', 'SAP.F', 'SHEL.L', '2330.TW', 'BTCUSDT', '^GDAXI'].map((s) => [s, row(s)?.state, row(s)?.reason])
  setLang('en')
  const home = 'Insider nur, wenn die Firma sie der SEC meldet; keine Schlagzeilen'
  const german = 'Insider von BaFin und, falls gemeldet, SEC; keine Schlagzeilen'
  assert.deepEqual(reasons, [
    ['AAPL', 'partial', 'Insider von der SEC, falls gemeldet; für Nachrichten und 8-K fehlt der Finnhub-Schlüssel'],
    ['SAP.DE', 'partial', german],
    ['SAP.F', 'partial', german],
    ['SHEL.L', 'partial', home],
    ['2330.TW', 'partial', home],
    ['BTCUSDT', 'none', 'Keine Insider-Daten für Krypto'],
    ['^GDAXI', 'none', 'Für diese Börse gibt es keine offene Quelle.']
  ])
})

test('a gap the user can close names the way: Finnhub key and forecast model, nothing else', () => {
  const fixes = (symbol: string, c = ctx) => coverageOf('rating', [symbol], c).flatMap((r) => (r.fix ? [[r.part, r.fix]] : []))
  assert.deepEqual(fixes('AAPL'), [['events', 'finnhub'], ['forecast', 'model']])
  // A Finnhub key brings nothing for these.
  for (const s of ['SAP.DE', 'BTCUSDT']) assert.deepEqual(fixes(s), [['forecast', 'model']], s)
  assert.deepEqual(fixes('AAPL', { ...ctx, hasFinnhub: true, hasModel: true }), [])
})

test('coverage of scenarios without model says why', () => {
  setLang('de')
  const rows = coverageOf('scenarios', ['AAPL'], ctx)
  setLang('en')
  assert.deepEqual(rows.map((r) => r.part), ['candles', 'forecast'])
  const forecast = rows.find((r) => r.part === 'forecast')
  assert.equal(forecast?.state, 'none')
  assert.match(forecast?.reason ?? '', /Prognosemodell/)
  assert.equal(coverageOf('scenarios', ['AAPL'], { ...ctx, hasModel: true }).find((r) => r.part === 'forecast')?.state, 'full')
})

test('rating covers all parts', () => {
  assert.deepEqual(coverageOf('rating', ['AAPL'], ctx).map((r) => r.part), ['candles', 'benchmark', 'events', 'riskFree', 'company', 'peers', 'description', 'forecast'])
  assert.ok(!coverageOf('rating', ['BTCUSDT'], ctx).some((r) => r.part === 'peers'))
  assert.deepEqual(coverageOf('thesis', ['AAPL'], ctx), [])
})

test('coverage of a watchlist', () => {
  const us = coverageOf('watchlist', ['AAPL', 'MSFT', 'NVDA'], ctx)
  assert.equal(us.filter((r) => r.part === 'candles').length, 3)
  assert.equal(us.find((r) => r.part === 'benchmark')?.state, 'full')
  assert.equal(us.some((r) => r.part === 'events' || r.part === 'riskFree' || r.part === 'forecast'), false)
  const mixed = coverageOf('watchlist', ['AAPL', 'SAP.DE'], ctx)
  assert.equal(mixed.find((r) => r.part === 'benchmark')?.state, 'none')
})

test('commonBenchmark: a value that is the index counts as having it', () => {
  const many = /verschiedenen Märkten|different markets/
  const none = /Kein Vergleichsindex|No benchmark/
  assert.deepEqual(commonBenchmark(['AAPL', 'SPY']), { symbol: 'SPY' })
  assert.deepEqual(commonBenchmark(['BTCUSDT', 'ETHUSDT', 'SOLUSDT']), { symbol: 'BTCUSDT' })
  assert.deepEqual(commonBenchmark(['AAPL', 'MSFT']), { symbol: 'SPY' })
  const mixed = commonBenchmark(['AAPL', 'SAP.DE'])
  assert.ok('reason' in mixed && many.test(mixed.reason))
  // Two indexes and a value without one: still different markets.
  const three = commonBenchmark(['AAPL', 'SAP.DE', 'VOD.L'])
  assert.ok('reason' in three && many.test(three.reason))
  for (const list of [['VOD.L', 'BARC.L'], ['AAPL', 'VOD.L'], ['ETHBTC', 'SOLBTC']]) {
    const r = commonBenchmark(list)
    assert.ok('reason' in r && none.test(r.reason), list.join())
  }
  const cov = coverageOf('watchlist', ['VOD.L', 'BARC.L'], ctx).find((r) => r.part === 'benchmark')
  assert.match(cov?.reason ?? '', none)
  assert.equal(coverageOf('watchlist', ['BTCUSDT', 'ETHUSDT'], ctx).find((r) => r.part === 'benchmark')?.symbol, 'BTCUSDT')
})

test('coverage: a past cut-off marks events partial', () => {
  const live = { ...ctx, hasFinnhub: true }
  const ev = (daysBack?: number) => coverageOf('risk', ['AAPL'], { ...live, daysBack }).find((r) => r.part === 'events')
  setLang('de')
  assert.equal(ev(0)?.state, 'full')
  assert.equal(ev(60)?.state, 'partial')
  assert.equal(ev(60)?.reason, 'Nachrichten nur für die letzten 30 Tage, 8-K für 12 Monate')
  assert.equal(coverageOf('risk', ['AAPL'], { ...ctx, daysBack: 60 }).find((r) => r.part === 'events')?.reason, 'Insider von der SEC, falls gemeldet; für Nachrichten und 8-K fehlt der Finnhub-Schlüssel')
  setLang('en')
})

test('company data: only for US filers, a row for the balance check, the valuation and the rating', () => {
  assert.equal(secEligible('MSFT'), true)
  assert.equal(secEligible('BRK.B'), true)
  for (const s of ['BTCUSDT', '^GDAXI', 'EURUSD=X']) assert.equal(secEligible(s), false, s)
  for (const s of ['SAP.DE', 'VOD.L']) assert.equal(secEligible(s), true, s)
  assert.deepEqual(coverageOf('balance', ['MSFT'], ctx).map((r) => r.part), ['candles', 'company'])
  const val = coverageOf('valuation', ['MSFT'], ctx)
  assert.deepEqual(val.map((r) => r.part), ['candles', 'benchmark', 'company'])
  assert.deepEqual(val.find((r) => r.part === 'company'), { part: 'company', state: 'full' })
  setLang('de')
  const sap = coverageOf('valuation', ['SAP.DE'], { ...ctx, yahooExtra: true }).find((r) => r.part === 'company')
  setLang('en')
  assert.deepEqual(sap, { part: 'company', state: 'partial', reason: 'Firmendaten nur bei Firmen mit SEC-Meldung (z. B. SAP, ASML)' })
  assert.equal(coverageOf('rating', ['MSFT'], ctx).find((r) => r.part === 'company')?.state, 'full')
  assert.equal(coverageOf('rating', ['BTCUSDT'], ctx).find((r) => r.part === 'company')?.state, 'none')
  // Similar companies stand or fall with the firm's own company data.
  for (const symbol of ['MSFT', 'SAP.DE', 'BTCUSDT']) {
    const rows = coverageOf('peers', [symbol], ctx)
    assert.deepEqual(rows.map((r) => r.part), ['candles', 'company', 'peers'])
    assert.deepEqual({ ...rows[2], part: 'company' }, rows[1])
  }
})

test('description: only with Yahoo as the price source or the extra, and never for a past cut-off', () => {
  const yahoo = { ...ctx, source: 'yahoo' as const }
  const row = (method: 'profile' | 'rating', symbol: string, c: Parameters<typeof coverageOf>[2]) => coverageOf(method, [symbol], c).find((r) => r.part === 'description')
  assert.deepEqual(coverageOf('profile', ['MSFT'], yahoo).map((r) => r.part), ['candles', 'company', 'description'])
  setLang('de')
  for (const method of ['profile', 'rating'] as const) {
    assert.deepEqual(row(method, 'MSFT', yahoo), { part: 'description', state: 'full' })
    assert.deepEqual(row(method, 'MSFT', ctx), { part: 'description', state: 'none', reason: 'Nur mit Yahoo als Kursquelle oder Ergänzung' })
    for (const s of ['MSFT', 'SAP.DE']) assert.equal(row(method, s, { ...ctx, yahooExtra: true })?.state, 'full', s)
    // Any cut-off set is a replay, also one of today.
    for (const daysBack of [0, 60]) assert.deepEqual(row(method, 'MSFT', { ...yahoo, daysBack }), { part: 'description', state: 'none', reason: 'Bei vergangenem Stichtag weggelassen: der Text ist der heutige' })
  }
  // No SEC figures, no run: the description says the same as the company row, live and in a replay.
  for (const symbol of ['BTCUSDT', '^GDAXI'])
    for (const c of [yahoo, { ...yahoo, daysBack: 60 }]) assert.deepEqual(row('profile', symbol, c), { part: 'description', state: 'none', reason: 'Firmendaten nur für Firmen mit US-Börsenmeldung (SEC)' }, symbol)
  setLang('en')
  assert.equal(row('rating', 'BTCUSDT', yahoo), undefined)
})

test('filing: prices and company data only; a home listing is partial with the reason, a coin has none', () => {
  setLang('de')
  assert.deepEqual(coverageOf('filing', ['AAPL'], ctx), [{ part: 'candles', symbol: 'AAPL', state: 'full' }, { part: 'company', state: 'full' }])
  assert.deepEqual(coverageOf('filing', ['SAP.DE'], ctx).find((r) => r.part === 'company'), { part: 'company', state: 'partial', reason: 'Risiken bei Auslandsfirmen nur, wenn der Bericht sauber lesbar ist' })
  assert.deepEqual(coverageOf('filing', ['BTCUSDT'], ctx).map((r) => [r.part, r.state]), [['candles', 'full'], ['company', 'none']])
  setLang('en')
})

test('secHome: home listings with an exchange suffix only', () => {
  for (const s of ['SAP.DE', '2330.TW']) assert.equal(secHome(s), true, s)
  for (const s of ['^GDAXI', 'EURUSD=X', 'BTCUSDT', 'AAPL', 'BRK.B']) assert.equal(secHome(s), false, s)
})

test('quarter: prices and company data only; a home listing is partial, a coin has none', () => {
  setLang('de')
  assert.deepEqual(coverageOf('quarter', ['AAPL'], ctx), [{ part: 'candles', symbol: 'AAPL', state: 'full' }, { part: 'company', state: 'full' }])
  assert.deepEqual(coverageOf('quarter', ['SAP.DE'], ctx).find((r) => r.part === 'company'), { part: 'company', state: 'partial', reason: 'Quartalszahlen nur von Firmen mit US-Quartalsbericht (10-Q)' })
  assert.deepEqual(coverageOf('quarter', ['BTCUSDT'], ctx).map((r) => [r.part, r.state]), [['candles', 'full'], ['company', 'none']])
  setLang('en')
})
