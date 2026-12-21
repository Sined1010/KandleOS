import { test, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import { alpacaQuotes, alpacaSplitFactor, outageOf, outageText, useAlpacaKeyStore } from './alpaca.ts'
import { fetchHttp, netError, setHttp, type HttpRes } from './http.ts'
import { setLang } from '../shared/i18n.ts'

setLang('de')
const KEYS = { id: 'PKABCDEFGHIJ1234567890', secret: 'abcdefghij1234567890abcdefghij1234567890' }
useAlpacaKeyStore(() => KEYS, async () => {})
afterEach(() => setHttp(fetchHttp))

const reply = (body: unknown) => ({ status: 200, ok: true, json: async () => body, text: async () => '', setCookies: [] })
const bar = (c: number) => ({ NVDA: [{ t: '2024-06-03T04:00:00Z', o: c, h: c, l: c, c, v: 1 }] })

test('alpacaSplitFactor is raw close over split-adjusted close', async () => {
  setHttp(async (url) => reply({ bars: url.includes('adjustment=raw') ? bar(1150) : bar(115) }))
  assert.equal(await alpacaSplitFactor('NVDA', '2024-06-03'), 10)
})

test('alpacaSplitFactor without a bar is a gap', async () => {
  setHttp(async () => reply({ bars: {} }))
  assert.deepEqual(await alpacaSplitFactor('NVDA', '2024-06-03'), { what: 'Splits', reason: 'Splits nicht bekannt' })
})

test('alpacaSplitFactor names a failed request with the neutral text, never the raw error', async () => {
  setHttp(async () => { throw new Error('Alpaca HTTP 503') })
  assert.deepEqual(await alpacaSplitFactor('NVDA', '2024-06-03'), { what: 'Splits', reason: 'Quelle hat nicht geantwortet' })
})

const failure = (http: () => Promise<HttpRes>): Promise<Error> => {
  setHttp(http)
  return alpacaQuotes(['AAPL']).then(() => assert.fail('no error'), (e) => e)
}
const status = (n: number) => async () => ({ ...reply({}), status: n, ok: false })
const broken = (e: Error) => async () => ({ ...reply({}), json: () => Promise.reject(e) })
const thrown = (e: Error) => () => Promise.reject(e)

test('outageOf tells an outage (no answer, 429, 5xx) from an answer', async () => {
  const cases: [string, () => Promise<HttpRes>, ReturnType<typeof outageOf>][] = [
    ['timeout', thrown(netError('timeout')), 'down'],
    ['no network', thrown(netError('Unable to resolve host "x"')), 'down'],
    ['Android: an error answer without a body, its status lost', thrown(netError('x', 'FileNotFoundException')), 'unknown'],
    ['429', status(429), 'limit'],
    ['503', status(503), 503],
    ['401', status(401), null],
    ['404', status(404), null],
    ['not JSON', broken(new SyntaxError('x')), null],
    ['cut off while reading', broken(new TypeError('terminated')), 'down']
  ]
  for (const [name, http, want] of cases) assert.equal(outageOf(await failure(http)), want, name)
})

test('a missing key is no outage, and the messages stay as they were', async () => {
  assert.equal((await failure(status(401))).message, 'Alpaca: API-Key ungültig')
  assert.equal((await failure(status(429))).message, 'Alpaca: Anfragelimit erreicht, gleich erneut versuchen')
  assert.equal((await failure(status(503))).message, 'Alpaca HTTP 503')
  useAlpacaKeyStore(() => null, async () => {})
  assert.equal(outageOf(await failure(status(503))), null)
  useAlpacaKeyStore(() => KEYS, async () => {})
})

test('outageText names the reason in short, never the raw error', () => {
  assert.deepEqual([outageText('down'), outageText('limit'), outageText(502)], ['Alpaca nicht erreichbar', 'Alpaca: Anfragelimit erreicht', 'Alpaca HTTP 502'])
})
