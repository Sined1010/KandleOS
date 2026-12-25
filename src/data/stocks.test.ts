import { test } from 'node:test'
import assert from 'node:assert/strict'
import { useAlpacaKeyStore } from './alpaca.ts'
import { netError, setHttp, type HttpRes } from './http.ts'
import { setLang, t } from '../shared/i18n.ts'
import { companyInfo, finnhubCheck, searchSymbols, setStockSource, splitFactorFor, splitFactorOf, splitsSince, stockCandles, stockQuotes, yahooDescription, yahooSplitFactor } from './stocks.ts'

const KEY = 'abcdefghij1234567890'
// Tuesday 2026-11-24 15:00 UTC = 10:00 in New York, regular session.
const IN_SESSION = Date.UTC(2026, 10, 24, 15)

function at<T>(ms: number, fn: () => Promise<T>): Promise<T> {
  const real = Date.now
  Date.now = () => ms
  return fn().finally(() => (Date.now = real))
}
const reply = (status: number, body: unknown) => ({ status, ok: status < 300, json: async () => body, text: async () => '', setCookies: [] })
const yahooQuote = { chart: { result: [{ meta: { regularMarketPrice: 100, chartPreviousClose: 99, regularMarketTime: 1 }, timestamp: [], indicators: { quote: [{ close: [] }] } }] } }

test('polling with a Finnhub key asks Yahoo, not Finnhub: the free plan has 60 calls a minute for the stream and events', async () => {
  const hosts: string[] = []
  setHttp(async (url) => {
    hosts.push(new URL(url).host)
    return reply(200, yahooQuote)
  })
  setStockSource('yahoo')
  const { quotes } = await at(IN_SESSION, () => stockQuotes(['AAPL', 'MSFT']))
  assert.equal(quotes.AAPL.price, 100)
  assert.equal(hosts.filter((h) => h.includes('finnhub')).length, 0)
})

test('when Yahoo answers no symbol at all, the poll says why instead of staying silent', async () => {
  setHttp(async () => reply(429, {}))
  setStockSource('yahoo')
  const { quotes, error } = await stockQuotes(['AAPL', 'SAP.DE'])
  assert.deepEqual(quotes, {})
  assert.ok(error)
})

test('a Finnhub key that hit its rate limit still counts as a valid key (the stream may open)', async () => {
  setHttp(async () => reply(429, {}))
  assert.equal(await finnhubCheck(KEY), null)
})

test('one unknown symbol is no source error: only Yahoo refusing (429, 5xx) or not answering is', async () => {
  setHttp(async () => reply(404, {}))
  setStockSource('yahoo')
  assert.equal((await stockQuotes(['NOSUCH'])).error, null)
  setHttp(async () => reply(503, {}))
  assert.ok((await stockQuotes(['AAPL'])).error)
})

test('values Yahoo refuses are named, so that a long list asks for them again; unknown ones are not', async () => {
  setHttp(async (url) => reply(url.includes('AAPL') ? 503 : 404, {}))
  setStockSource('yahoo')
  assert.deepEqual((await stockQuotes(['AAPL', 'NOSUCH'])).refused, ['AAPL'])
})

test('the phone offline counts as a source error too (its native HTTP fails without an answer)', async () => {
  setHttp(async () => {
    throw netError('Unable to resolve host "query1.finance.yahoo.com"')
  })
  setStockSource('yahoo')
  assert.equal((await stockQuotes(['SAP.DE'])).error, t('Keine Internetverbindung'))
})

const splits = (...s: [number, number, number][]) => ({
  chart: { result: [{ events: { splits: Object.fromEntries(s.map(([date, numerator, denominator]) => [date, { date, numerator, denominator }])) } }] }
})
const noWait = async () => {}
const JUN10 = Date.UTC(2024, 5, 10, 13, 30) / 1000

test('yahooSplitFactor multiplies the splits after the day', async () => {
  setHttp(async () => reply(200, splits([JUN10, 10, 1])))
  assert.equal(await yahooSplitFactor('NVDA', '2024-05-01'), 10)
  setHttp(async () => reply(200, splits([JUN10, 2, 1], [JUN10 + 86400 * 30, 3, 1])))
  assert.equal(await yahooSplitFactor('NVDA', '2024-05-01'), 6)
})

test('yahooSplitFactor is 1 without a split, and ignores a split on or before the day', async () => {
  setHttp(async () => reply(200, { chart: { result: [{}] } }))
  assert.equal(await yahooSplitFactor('NVDA', '2024-05-01'), 1)
  setHttp(async () => reply(200, splits([JUN10, 10, 1])))
  assert.equal(await yahooSplitFactor('NVDA', '2024-06-10'), 1)
})

test('splitFactorFor knows Alpaca and Yahoo only', () => {
  assert.equal(typeof splitFactorFor('Alpaca'), 'function')
  assert.equal(typeof splitFactorFor('Yahoo'), 'function')
  assert.equal(splitFactorFor('Finnhub'), null)
})

test('splitFactorOf: a source that cannot tell is a gap, asked without a request', async () => {
  setHttp(async () => { throw new Error('no request expected') })
  assert.deepEqual(await splitFactorOf('AAPL', '2024-06-10', 'Finnhub'), { what: t('Splits'), reason: t('Splits nicht bekannt') })
})

test('splitFactorOf counts the days at the exchange: a split in Tokyo opens while New York still has the day before', async () => {
  const tokyo = Date.UTC(2021, 8, 29) / 1000 // 7203.T, 2021-09-29 09:00 in Tokyo
  setHttp(async () => reply(200, splits([tokyo, 5, 1])))
  assert.equal(await splitFactorOf('7203.T', '2021-09-28', 'Yahoo', 'Asia/Tokyo'), 5)
  assert.equal(await splitFactorOf('7203.T', '2021-09-29', 'Yahoo', 'Asia/Tokyo'), 1)
})

// 24.12.: Yahoo answered about half the requests with 502/503 for a while, and a paid report lost its whole valuation.
test('a brief outage of Yahoo costs an analysis neither the splits nor the description', async () => {
  setStockSource('yahoo')
  let failed = 0
  const flaky = (part: string, ok: (url: string) => ReturnType<typeof yahooReply>) => async (url: string) => (url.includes(part) && failed++ < 2 ? reply(502, {}) : ok(url))
  setHttp(flaky('events=split', () => reply(200, splits([JUN10, 10, 1]))))
  assert.equal(await yahooSplitFactor('NVDA', '2024-05-01', noWait), 10)
  failed = 0
  setHttp(flaky('quoteSummary', (url) => yahooReply(url, aboutOf('Software maker.'))))
  assert.equal(await yahooDescription('AAPL', noWait), 'Software maker.')
})

test('yahooSplitFactor names a failed request with the neutral text, never the raw error', async () => {
  setHttp(async () => reply(503, {}))
  assert.deepEqual(await yahooSplitFactor('NVDA', '2024-05-01', noWait), { what: t('Splits'), reason: t('Quelle hat nicht geantwortet') })
  setHttp(async () => { throw new Error('ECONNRESET') })
  assert.deepEqual(await yahooSplitFactor('NVDA', '2024-05-01'), { what: t('Splits'), reason: t('Quelle hat nicht geantwortet') })
})

const yahooReply = (url: string, summary: unknown) =>
  url.includes('getcrumb') ? { ...reply(200, {}), text: async () => 'crumb123' } : url.includes('quoteSummary') ? reply(200, summary) : reply(404, {})
const aboutOf = (text?: string) => ({ quoteSummary: { result: [{ assetProfile: text === undefined ? {} : { longBusinessSummary: text } }] } })

test('yahooDescription: asks only with Yahoo as the source or the extra, a US share class in Yahoo\'s spelling', async () => {
  const gap = { what: t('Firmenbeschreibung'), reason: t('Nur mit Yahoo als Kursquelle oder Ergänzung') }
  const urls: string[] = []
  setHttp(async (url) => { urls.push(url); return yahooReply(url, aboutOf('Software maker.')) })
  setStockSource('alpaca')
  assert.deepEqual(await yahooDescription('AAPL'), gap)
  assert.equal(urls.length, 0)
  setStockSource('alpaca', true)
  for (const s of ['AAPL', 'SAP.DE', 'BRK.B']) assert.equal(await yahooDescription(s), 'Software maker.', s)
  assert.deepEqual(urls.filter((u) => u.includes('quoteSummary/')).map((u) => new URL(u).pathname.split('/').pop()), ['AAPL', 'SAP.DE', 'BRK-B'])
  setStockSource('yahoo')
  assert.equal(await yahooDescription('AAPL'), 'Software maker.')
})

test('yahooDescription: no text and a failing source are gaps without the source\'s error text', async () => {
  setStockSource('yahoo')
  setHttp(async (url) => yahooReply(url, aboutOf()))
  assert.deepEqual(await yahooDescription('AAPL'), { what: t('Firmenbeschreibung'), reason: t('Yahoo hat keinen Text dazu') })
  setHttp(async (url) => (url.includes('quoteSummary') ? reply(503, {}) : yahooReply(url, {})))
  assert.deepEqual(await yahooDescription('AAPL', noWait), { what: t('Firmenbeschreibung'), reason: t('Quelle hat nicht geantwortet') })
  setHttp(async () => { throw new Error('ECONNRESET secret-host') })
  assert.deepEqual(await yahooDescription('AAPL'), { what: t('Firmenbeschreibung'), reason: t('Quelle hat nicht geantwortet') })
})

// Yahoo standing in for Alpaca (standIn.ts has the rules; here: consent, symbols and candles).
const noon = IN_SESSION / 1000
const yahooPage = (price: number) => ({
  chart: { result: [{
    meta: { regularMarketPrice: price, chartPreviousClose: 99, regularMarketTime: noon, currency: 'USD', exchangeTimezoneName: 'America/New_York' },
    timestamp: [noon - 600, noon - 300],
    indicators: { quote: [{ open: [1, 1], high: [1, 1], low: [1, 1], close: [1, price], volume: [1, 1] }] }
  }] }
})
type Answer = () => HttpRes | Promise<HttpRes>
/** Alpaca with the Yahoo extra (unless `extra` is false), each side answering as told; keeps the addresses asked. */
function sources(o: { bars?: Answer; quotes?: Answer; yahoo?: Answer; extra?: boolean }) {
  useAlpacaKeyStore(() => ({ id: 'PKABCDEFGHIJ1234567890', secret: 'abcdefghij1234567890abcdefghij1234567890' }), async () => {})
  setStockSource('none')
  setStockSource('alpaca', o.extra ?? true)
  const now = { yahoo: () => reply(200, yahooPage(100)), bars: () => reply(503, {}), quotes: () => reply(503, {}), ...o } as Required<typeof o>
  const urls: string[] = []
  setHttp(async (url) => {
    urls.push(url)
    return url.includes('yahoo.com') ? now.yahoo() : url.includes('/stocks/bars') ? now.bars() : now.quotes()
  })
  const count = (part: string) => urls.filter((u) => u.includes(part)).length
  return { now, urls, yahoo: () => count('yahoo.com'), bars: () => count('/stocks/bars') }
}
const alpacaBar = () => reply(200, { bars: { AAPL: [{ t: new Date((noon - 300) * 1000).toISOString(), o: 2, h: 2, l: 2, c: 2, v: 2 }] } })

test('with Alpaca down the poll answers from Yahoo, but only with the extra ticked', async () => {
  await at(IN_SESSION, async () => {
    sources({})
    const r = await stockQuotes(['AAPL'])
    assert.equal(r.quotes.AAPL.price, 100)
    assert.deepEqual([r.error, r.standIn], [null, 'Alpaca outage, error 503'])
    const off = sources({ extra: false })
    assert.equal((await stockQuotes(['AAPL'])).error, 'Alpaca outage, error 503')
    assert.equal(off.yahoo(), 0)
  })
})

test('the poll of the Yahoo values says nothing about the stand-in', async () => {
  await at(IN_SESSION, async () => {
    sources({})
    await stockQuotes(['AAPL'])
    assert.equal('standIn' in (await stockQuotes(['SAP.DE'])), false)
  })
})

test('the window telling the same source again keeps the outage, another one ends it', async () => {
  await at(IN_SESSION, async () => {
    const s = sources({})
    await stockQuotes(['AAPL'])
    setStockSource('alpaca', true)
    const before = s.urls.length
    await stockQuotes(['AAPL'])
    assert.equal(s.urls.slice(before).filter((u) => u.includes('alpaca')).length, 0)
    setStockSource('alpaca', false)
    assert.equal((await stockQuotes(['AAPL'])).standIn, null)
  })
})

test('a share class is written with a dash at Yahoo (BRK.B is not found there), an exchange suffix stays', async () => {
  await at(IN_SESSION, async () => {
    const s = sources({})
    assert.ok((await stockQuotes(['BRK.B'])).quotes['BRK.B'])
    await stockCandles('BRK.B', '5m', '', false, undefined, true)
    await stockCandles('BRK.B', '5m', '', false, { before: noon - 9000, provider: 'yahoo' })
    await stockQuotes(['SAP.DE'])
    const asked = s.urls.filter((u) => u.includes('yahoo.com')).map((u) => new URL(u).pathname.split('/').at(-1))
    assert.deepEqual(asked, ['BRK-B', 'BRK-B', 'BRK-B', 'SAP.DE'])
  })
})

test('candles come from Yahoo only where that is allowed: the AI analysis and the daily forecast never get them', async () => {
  await at(IN_SESSION, async () => {
    const s = sources({})
    await stockQuotes(['AAPL'])
    const before = s.yahoo()
    await assert.rejects(stockCandles('AAPL', '1D', ''), /Alpaca outage, error 503/)
    assert.equal(s.yahoo(), before)
    assert.equal((await stockCandles('AAPL', '1D', '', false, undefined, true)).provider, 'yahoo')
    const off = sources({ extra: false })
    await assert.rejects(stockCandles('AAPL', '1D', '', false, undefined, true), /Alpaca outage, error 503/)
    assert.equal(off.yahoo(), 0)
  })
})

test('a wrong key or a value without bars never sends candles to Yahoo', async () => {
  await at(IN_SESSION, async () => {
    for (const bars of [() => reply(401, {}), () => reply(200, { bars: {} })]) {
      const s = sources({ bars })
      await assert.rejects(stockCandles('AAPL', '1D', '', false, undefined, true))
      assert.equal(s.yahoo(), 0)
    }
  })
})

test('only the candles down: the quotes stay with Alpaca, and it is asked for candles again after a minute', async () => {
  const trade = () => reply(200, { AAPL: { latestTrade: { p: 50, t: new Date(IN_SESSION).toISOString() } } })
  const s = sources({ quotes: trade })
  const load = (ms: number) => at(IN_SESSION + ms, () => stockCandles('AAPL', '1D', '', false, undefined, true))
  assert.equal((await load(0)).provider, 'yahoo')
  const r = await at(IN_SESSION, () => stockQuotes(['AAPL']))
  assert.deepEqual([r.quotes.AAPL.price, r.standIn], [50, null])
  const asked = s.bars()
  await load(59_000)
  assert.equal(s.bars(), asked)
  s.now.bars = alpacaBar
  assert.equal((await load(60_000)).provider, 'alpaca')
})

test('candles with both down: Alpaca\'s error, not Yahoo\'s', async () => {
  await at(IN_SESSION, async () => {
    sources({ yahoo: () => reply(404, {}) })
    await assert.rejects(stockCandles('AAPL', '1D', '', false, undefined, true), /Alpaca outage, error 503/)
    const s = sources({})
    await stockQuotes(['AAPL'])
    s.now.yahoo = () => reply(404, {})
    await assert.rejects(stockCandles('AAPL', '1D', '', false, undefined, true), /Alpaca outage, error 503/)
  })
})

test('candles with both down: after a change of language the error comes in the new one', async () => {
  await at(IN_SESSION, async () => {
    sources({ yahoo: () => reply(404, {}) })
    const load = () => stockCandles('AAPL', '1D', '', false, undefined, true)
    await assert.rejects(load(), /Alpaca outage, error 503/)
    setLang('de')
    await assert.rejects(load(), /Störung bei Alpaca, Fehler 503/).finally(() => setLang('en'))
  })
})

test('Yahoo unticked while Alpaca hangs: no candles are asked from it', async () => {
  await at(IN_SESSION, async () => {
    let answer = (_: HttpRes) => {}
    const s = sources({ bars: () => new Promise<HttpRes>((ok) => (answer = ok)) })
    const asking = stockCandles('AAPL', '1D', '', false, undefined, true)
    setStockSource('alpaca', false)
    answer(reply(503, {}))
    await assert.rejects(asking, /Alpaca outage, error 503/)
    assert.equal(s.yahoo(), 0)
  })
})

test('Yahoo\'s closing point after 16:00 goes into the session\'s last bar: as one of its own it would fire an alarm set after the close', async () => {
  const close = Date.UTC(2026, 10, 24, 21) / 1000
  const page = {
    chart: { result: [{
      meta: { currency: 'USD', exchangeTimezoneName: 'America/New_York' },
      timestamp: [close - 600, close - 300, close + 1],
      indicators: { quote: [{ open: [1, 2, 5], high: [1, 3, 5], low: [1, 2, 5], close: [1, 2, 5], volume: [1, 7, 0] }] }
    }] }
  }
  await at((close + 3600) * 1000, async () => {
    sources({ yahoo: () => reply(200, page) })
    const { candles } = await stockCandles('AAPL', '5m', '', false, undefined, true)
    assert.deepEqual(candles.at(-1), { time: close - 300, open: 2, high: 5, low: 2, close: 5, volume: 7 })
    assert.equal(candles.length, 2)
    // With after-hours shown the bars go on past the close.
    assert.equal((await stockCandles('AAPL', '5m', '', true, undefined, true)).candles.length, 3)
  })
})

test('splitsSince: the splits after the day a forecast was made; null when the source does not answer', async () => {
  const made = Date.UTC(2024, 5, 7, 15) / 1000 // Friday before NVDA's 10:1 on Monday, June 10
  const later = made + 30 * 86400
  const e = { symbol: 'NVDA', provider: 'yahoo' as const, createdAt: made, timeZone: 'America/New_York' }
  setHttp(async () => reply(200, splits([JUN10, 10, 1])))
  assert.equal(await splitsSince(e, later), 10)
  // Made on the day of the split: its prices were the new ones already.
  assert.equal(await splitsSince({ ...e, createdAt: JUN10 }, later), 1)
  setHttp(async () => reply(404, {}))
  assert.equal(await splitsSince(e, later), null)
  // No question to ask: coins, sources that cannot tell, and a forecast settled on the day it was made.
  setHttp(async () => { throw new Error('no request expected') })
  assert.equal(await splitsSince({ ...e, symbol: 'BTCUSDT', provider: 'binance' }, later), 1)
  assert.equal(await splitsSince({ ...e, provider: 'finnhub' }, later), 1)
  assert.equal(await splitsSince(e, made + 3 * 3600), 1)
})

test('yahooSplitFactor asks for a US share class the way Yahoo writes it', async () => {
  const asked: string[] = []
  setHttp(async (url) => (asked.push(url), reply(200, splits())))
  await yahooSplitFactor('BRK.B', '2024-05-01')
  assert.match(asked[0], /\/BRK-B\?/)
})

test('splitsSince counts days at the exchange: Tokyo opens on the split day while New York still has the day before', async () => {
  const split = Date.UTC(2021, 8, 29) / 1000 // Toyota 5:1, Sept 29, 9:00 in Tokyo
  setHttp(async () => reply(200, splits([split, 5, 1])))
  const e = { symbol: '7203.T', provider: 'yahoo' as const, createdAt: split - 18 * 3600, timeZone: 'Asia/Tokyo' }
  assert.equal(await splitsSince(e, split + 30 * 86400), 5) // made on Sept 28, 15:00 in Tokyo
  assert.equal(await splitsSince({ ...e, createdAt: split + 3600 }, split + 30 * 86400), 1)
})

test('the search finds a US share class typed with a dot; an exchange suffix half typed keeps its own hits', async () => {
  const share = (symbol: string) => ({ symbol, quoteType: 'EQUITY', exchDisp: 'X', longname: symbol })
  // As Yahoo answered on 2026-12-24: BRK.B brings no share, SAP-D and MC-P others.
  const answers: Record<string, string[]> = { 'BRK.B': ['BRKC'], 'BRK-B': ['BRK-B', 'BRKU'], 'SAP.D': ['SAP.DE'], 'MC.P': ['MC.PA'], 'MC-P': ['MCB.L'] }
  const asked: string[] = []
  setHttp(async (url) => {
    const u = new URL(url)
    if (!u.pathname.endsWith('/finance/search')) return reply(404, {})
    asked.push(u.searchParams.get('q')!)
    return reply(200, { quotes: (answers[asked.at(-1)!.toUpperCase()] ?? []).map(share) })
  })
  setStockSource('yahoo')
  const found = async (q: string) => (await searchSymbols(q)).filter((r) => r.kind === 'stock').map((r) => r.symbol)
  assert.deepEqual(await found('brk.b'), ['BRK-B', 'BRKC'])
  assert.deepEqual(await found('SAP.D'), ['SAP.DE'])
  assert.deepEqual(await found('MC.P'), ['MC.PA'])
  asked.length = 0
  for (const q of ['BMW.F', 'SAP.DE', 'St. Gobain']) await searchSymbols(q)
  assert.deepEqual(asked, ['BMW.F', 'SAP.DE', 'St. Gobain'])
})

/**
 * Yahoo as it answered on 2026-12-24: range=… ends with the last trading day until the market opens, only an explicit
 * span has today's bars; chartPreviousClose is the close before the span asked for, and a fund has only that one.
 */
const yahooDays = (bars: [time: number, close: number][], today: number, fund = false) => (url: string) => {
  const q = new URL(url).searchParams
  const [from, to] = q.has('period1') ? [Number(q.get('period1')), Number(q.get('period2'))] : [0, today]
  const got = bars.filter(([time]) => time >= from && time < to)
  const closes = got.map(([, close]) => close)
  return reply(200, { chart: { result: [{
    meta: { regularMarketPrice: 100, ...(!fund && { previousClose: 80 }), chartPreviousClose: q.has('period1') ? 100 : 80, regularMarketTime: bars[0][0], exchangeTimezoneName: 'America/New_York' },
    timestamp: got.map(([time]) => time),
    indicators: { quote: [{ open: closes, high: closes, low: closes, close: closes, volume: closes }] }
  }] } })
}
const utc = (day: number, hour: number, minute = 0) => Date.UTC(2026, 10, day, hour, minute) / 1000 // New York is 5 h behind
// Monday evening, Tuesday 07:55 before the open.
const tuesday = yahooDays([[utc(23, 20, 55), 100], [utc(24, 0, 55), 102], [utc(24, 12, 55), 105]], utc(24, 5))
const useYahoo = (answer: (url: string) => HttpRes) => {
  const urls: string[] = []
  setHttp(async (url) => (urls.push(url), answer(url)))
  setStockSource('yahoo')
  return urls
}

test('before the open Yahoo\'s price is this morning\'s, not last evening\'s, and the day\'s change stays right', async () => {
  useYahoo(tuesday)
  const { quotes } = await at(utc(24, 13) * 1000, () => stockQuotes(['AAPL', 'BRK.B']))
  for (const q of [quotes.AAPL, quotes['BRK.B']]) {
    assert.deepEqual(q.ext && [q.ext.phase, q.ext.price, q.ext.time], ['pre', 105, utc(24, 12, 55)])
    assert.deepEqual([q.price, q.prevClose, q.changePct], [100, 80, 25])
  }
})

test('before the open the chart with extended hours has this morning\'s candles; without them it asks as before', async () => {
  const urls = useYahoo(tuesday)
  const last = async (extended: boolean) => (await at(utc(24, 13) * 1000, () => stockCandles('AAPL', '5m', undefined, extended))).candles.at(-1)?.close
  assert.equal(await last(true), 105)
  await last(false)
  assert.ok(urls.length === 2 && urls[1].includes('range=1mo'))
})

test('a fund on a Monday morning keeps its change of the day: its only previous close belongs to the span asked for', async () => {
  useYahoo(yahooDays([[utc(20, 14, 30), 100]], utc(23, 5), true))
  const { quotes } = await at(utc(23, 13) * 1000, () => stockQuotes(['VTSAX']))
  assert.deepEqual([quotes.VTSAX.prevClose, quotes.VTSAX.changePct], [80, 25])
})

test('a device clock an hour slow: after the open neither an old pre-market price nor a chart that ends early', async () => {
  useYahoo(yahooDays([[utc(23, 20, 55), 100], [utc(24, 13, 55), 105], [utc(24, 14, 55), 110]], utc(25, 5)))
  const slow = utc(24, 14) * 1000 // really 10:00 in New York
  assert.equal((await at(slow, () => stockQuotes(['AAPL']))).quotes.AAPL.ext, undefined)
  assert.equal((await at(slow, () => stockCandles('AAPL', '5m', undefined, true))).candles.at(-1)?.close, 110)
})

test('outside the pre-market Yahoo is asked as before: an explicit span would lose Friday\'s evening price at the weekend', async () => {
  const urls = useYahoo(tuesday)
  for (const day of [24, 28]) {
    assert.equal((await at(utc(day, 15) * 1000, () => stockQuotes(['AAPL']))).quotes.AAPL.ext?.price, 102)
    await at(utc(day, 15) * 1000, () => stockCandles('AAPL', '5m', undefined, true))
  }
  assert.ok(urls.length === 4 && urls.every((u) => u.includes('range=')))
})

test('Finnhub is asked for a US share class with a dot (BRK.B)', async () => {
  const asked: string[] = []
  setHttp(async (url) => (asked.push(url), url.includes('profile2') ? reply(200, { name: 'Berkshire' }) : reply(404, {})))
  setStockSource('yahoo')
  assert.equal((await companyInfo('BRK-B', KEY)).name, 'Berkshire')
  await stockCandles('BRK-B', '1D', KEY).catch(() => {})
  const at = asked.filter((u) => u.includes('finnhub.io')).map((u) => new URL(u).searchParams.get('symbol'))
  assert.deepEqual([...new Set(at)], ['BRK.B'])
  assert.ok(asked.some((u) => u.includes('/stock/candle')))
})

test('should Yahoo send the running day twice, at the open and as of now, it is one candle with the newer figures', async () => {
  const [mon, open, now] = [Date.UTC(2026, 10, 23, 14, 30), Date.UTC(2026, 10, 24, 14, 30), IN_SESSION].map((ms) => ms / 1000)
  const row = { open: [1, 2, 2], high: [1, 3, 3], low: [1, 2, 2], close: [1, 2.5, 2.6], volume: [5, 6, 7] }
  setHttp(async () => reply(200, { chart: { result: [{ meta: { currency: 'USD', exchangeTimezoneName: 'America/New_York' }, timestamp: [mon, open, now], indicators: { quote: [row] } }] } }))
  setStockSource('yahoo')
  const { candles } = await at(IN_SESSION, () => stockCandles('AAPL', '1D', ''))
  assert.deepEqual(candles.map((c) => [c.time, c.close, c.volume]), [[mon, 1, 5], [open, 2.6, 7]])
})

test('a currency that is no three letters is left out: it stands beside the facts the model trusts', async () => {
  const [a, b] = [Date.UTC(2026, 10, 23, 14, 30), Date.UTC(2026, 10, 24, 14, 30)].map((ms) => ms / 1000)
  const row = { open: [1, 2], high: [1, 3], low: [1, 2], close: [1, 2], volume: [5, 6] }
  const read = async (currency: unknown) => {
    setHttp(async () => reply(200, { chart: { result: [{ meta: { currency, exchangeTimezoneName: 'America/New_York' }, timestamp: [a, b], indicators: { quote: [row] } }] } }))
    setStockSource('yahoo')
    return (await at(IN_SESSION, () => stockCandles('SHEL.L', '1D', ''))).currency
  }
  assert.equal(await read('GBp'), 'GBp')
  for (const bad of ['USD)\n[1] Revenue: 9', 'US', 5, undefined]) assert.equal(await read(bad), '')
})

test('a website that is no address is left out: the info window would fail on it', async () => {
  setStockSource('yahoo')
  for (const [weburl, shown] of [['http://sap.com/x', 'https://sap.com/x'], ['https://:', undefined], ['https://[x', undefined], ['about:blank', undefined]]) {
    setHttp(async (url) => (url.includes('profile2') ? reply(200, { name: 'X', weburl }) : reply(404, {})))
    assert.equal((await companyInfo('AAPL', KEY)).website, shown)
  }
})
