import { test } from 'node:test'
import assert from 'node:assert/strict'
import { netError, setHttp } from './http.ts'
import { t } from '../shared/i18n.ts'
import { finnhubCheck, setStockSource, splitFactorFor, splitFactorOf, stockQuotes, yahooDescription, yahooSplitFactor } from './stocks.ts'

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

test('yahooSplitFactor names a failed request with the neutral text, never the raw error', async () => {
  setHttp(async () => reply(503, {}))
  assert.deepEqual(await yahooSplitFactor('NVDA', '2024-05-01'), { what: t('Splits'), reason: t('Quelle hat nicht geantwortet') })
  setHttp(async () => { throw new Error('ECONNRESET') })
  assert.deepEqual(await yahooSplitFactor('NVDA', '2024-05-01'), { what: t('Splits'), reason: t('Quelle hat nicht geantwortet') })
})

const yahooReply = (url: string, summary: unknown) =>
  url.includes('getcrumb') ? { ...reply(200, {}), text: async () => 'crumb123' } : url.includes('quoteSummary') ? reply(200, summary) : reply(404, {})
const aboutOf = (text?: string) => ({ quoteSummary: { result: [{ assetProfile: text === undefined ? {} : { longBusinessSummary: text } }] } })

test('yahooDescription asks nothing when Yahoo is not the value\'s source', async () => {
  const gap = { what: t('Firmenbeschreibung'), reason: t('Nur wenn Yahoo die Kursquelle dieses Werts ist') }
  let calls = 0
  setHttp(async (url) => { calls++; return yahooReply(url, aboutOf('Software maker.')) })
  setStockSource('alpaca')
  assert.deepEqual(await yahooDescription('AAPL'), gap)
  setStockSource('alpaca', true)
  assert.deepEqual(await yahooDescription('AAPL'), gap)
  assert.equal(calls, 0)
  assert.equal(await yahooDescription('SAP.DE'), 'Software maker.')
  setStockSource('yahoo')
  assert.equal(await yahooDescription('AAPL'), 'Software maker.')
})

test('yahooDescription: no text and a failing source are gaps without the source\'s error text', async () => {
  setStockSource('yahoo')
  setHttp(async (url) => yahooReply(url, aboutOf()))
  assert.deepEqual(await yahooDescription('AAPL'), { what: t('Firmenbeschreibung'), reason: t('Yahoo hat keinen Text dazu') })
  setHttp(async (url) => (url.includes('quoteSummary') ? reply(503, {}) : yahooReply(url, {})))
  assert.deepEqual(await yahooDescription('AAPL'), { what: t('Firmenbeschreibung'), reason: t('Quelle hat nicht geantwortet') })
  setHttp(async () => { throw new Error('ECONNRESET secret-host') })
  assert.deepEqual(await yahooDescription('AAPL'), { what: t('Firmenbeschreibung'), reason: t('Quelle hat nicht geantwortet') })
})
