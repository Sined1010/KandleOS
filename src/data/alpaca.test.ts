import { test, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import { alpacaQuotes, alpacaSplitFactor, outageOf, outageText, setAlpacaKeys, useAlpacaKeyStore } from './alpaca.ts'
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

test('every failure is named in plain words, never by the raw error', async () => {
  const cases: [string, () => Promise<HttpRes>, string][] = [
    ['401', status(401), 'Alpaca: API-Key ungültig'],
    ['429', status(429), 'Alpaca: Anfragelimit erreicht, gleich erneut versuchen'],
    ['503', status(503), 'Störung bei Alpaca, Fehler 503'],
    ['PC: no connection', thrown(new TypeError('fetch failed')), 'Alpaca nicht erreichbar'],
    ['PC: timeout', thrown(new DOMException('The operation was aborted due to timeout', 'TimeoutError')), 'Alpaca nicht erreichbar'],
    ['cut off while reading', broken(new TypeError('terminated')), 'Alpaca nicht erreichbar'],
    ['a web page instead of data', broken(new SyntaxError('Unexpected token \'<\'')), 'Alpaca hat mit einem Fehler geantwortet'],
    ['phone: timeout', thrown(netError('timeout')), 'Alpaca nicht erreichbar'],
    ['phone: other', thrown(netError('Connection reset')), 'Alpaca nicht erreichbar'],
    ['phone: offline', thrown(netError('Unable to resolve host "x"')), 'Keine Internetverbindung'],
    ['phone: an error answer without a body', thrown(netError('https://data.alpaca.markets/v2/x', 'FileNotFoundException')), 'Alpaca hat mit einem Fehler geantwortet']
  ]
  for (const [name, http, want] of cases) assert.equal((await failure(http)).message, want, name)
})

test('the raw error stays in cause', async () => {
  const raw = new TypeError('fetch failed')
  assert.equal((await failure(thrown(raw))).cause, raw)
})

test('a failed key check gives the same words', async () => {
  setHttp(thrown(new TypeError('fetch failed')))
  assert.equal(await setAlpacaKeys(KEYS.id, KEYS.secret), 'Alpaca nicht erreichbar')
})

test('a missing key is no outage', async () => {
  useAlpacaKeyStore(() => null, async () => {})
  assert.equal(outageOf(await failure(status(503))), null)
  useAlpacaKeyStore(() => KEYS, async () => {})
})

test('outageText names the reason in short, never the raw error', () => {
  assert.deepEqual([outageText('down'), outageText('limit'), outageText(502)], ['Alpaca nicht erreichbar', 'Alpaca: Anfragelimit erreicht', 'Störung bei Alpaca, Fehler 502'])
})

/** Alpaca as it answers a snapshot request: one bad symbol refuses the whole list. Counts the requests. */
function picky(bad: string[], assets: string[] = []) {
  const asked: string[][] = []
  setHttp(async (url) => {
    if (url.includes('/v2/assets')) return assets.length ? reply(assets.map((symbol) => ({ symbol, name: symbol }))) : { ...reply({}), status: 500, ok: false }
    const symbols = decodeURIComponent(new URL(url).searchParams.get('symbols')!).split(',')
    asked.push(symbols)
    const hit = symbols.find((s) => bad.includes(s))
    if (hit) return { ...reply({ message: `code=400, message=invalid symbol: ${hit}` }), status: 400, ok: false }
    return reply(Object.fromEntries(symbols.map((s) => [s, { latestTrade: { p: 10, t: '2026-12-22T16:00:00Z' } }])))
  })
  return asked
}

test('a symbol Alpaca refuses costs only its own price, and is not asked for again', async () => {
  const asked = picky(['GMEA'])
  assert.deepEqual(Object.keys(await alpacaQuotes(['AAPL', 'GMEA', 'MSFT'])), ['AAPL', 'MSFT'])
  assert.equal(asked.length, 2)
  assert.deepEqual(Object.keys(await alpacaQuotes(['AAPL', 'GMEA', 'MSFT'])), ['AAPL', 'MSFT'])
  assert.deepEqual(asked[2], ['AAPL', 'MSFT'])
  assert.deepEqual(await alpacaQuotes(['GMEA']), {})
  assert.equal(asked.length, 3)
})

test('a refused share class is matched to its own symbol', async () => {
  picky(['QQX.B'])
  assert.deepEqual(Object.keys(await alpacaQuotes(['QQX-B', 'AAPL'])), ['AAPL'])
})

test('without the asset list: at most 6 requests at a time, the next round gets through', async () => {
  const bad = ['NIXA', 'NIXB', 'NIXC', 'NIXD', 'NIXE', 'NIXF', 'NIXG', 'NIXH']
  const asked = picky(bad)
  await assert.rejects(alpacaQuotes([...bad, 'AAPL']), /Alpaca HTTP 400/)
  assert.equal(asked.length, 6)
  assert.deepEqual(Object.keys(await alpacaQuotes([...bad, 'AAPL'])), ['AAPL'])
})

test('many refused symbols: those on Alpaca\'s asset list get their prices at once', async () => {
  const bad = ['BADA', 'BADB', 'BADC', 'BADD', 'BADE', 'BADF', 'BADG', 'BADH']
  const asked = picky(bad, ['AAPL', 'MSFT', 'BRK.B'])
  assert.deepEqual(Object.keys(await alpacaQuotes([...bad, 'AAPL', 'BRK-B', 'GOOD'])), ['AAPL', 'BRK-B'])
  // Once with all, once for the listed ones, then at most 5 for the rest.
  assert.ok(asked.length <= 7, String(asked.length))
  // Not on the list is no proof: such a value is only given up when Alpaca itself refuses it.
  assert.deepEqual(Object.keys(await alpacaQuotes([...bad, 'AAPL', 'BRK-B', 'GOOD'])), ['AAPL', 'BRK-B', 'GOOD'])
})

test('a long list goes out in requests of 500; one that fails counts as Alpaca failing, so that Yahoo steps in and the user is told', async () => {
  const many = Array.from({ length: 1100 }, (_, i) => 'L' + String.fromCharCode(65 + Math.floor(i / 676), 65 + (Math.floor(i / 26) % 26), 65 + (i % 26)))
  const asked = picky([])
  assert.equal(Object.keys(await alpacaQuotes(many)).length, 1100)
  assert.deepEqual(asked.map((x) => x.length), [500, 500, 100])
  const all = asked.flat()
  setHttp(async (url) => {
    const list = decodeURIComponent(/symbols=([^&]*)/.exec(url)![1]).split(',')
    return list.includes(all[0]) ? { ...reply({}), status: 504, ok: false } : reply(Object.fromEntries(list.map((x) => [x, { latestTrade: { p: 1, t: '2026-12-21T16:00:00Z' } }])))
  })
  assert.equal(outageOf(await alpacaQuotes(many).then(() => null, (e) => e)), 504)
})

test('any other refusal stays an error and is asked once', async () => {
  for (const message of ['code=400, message=invalid feed', 'code=400, message=invalid symbol: ELSE']) {
    let asked = 0
    setHttp(async () => (asked++, { ...reply({ message }), status: 400, ok: false }))
    await assert.rejects(alpacaQuotes(['AAPL']), /^Error: Alpaca HTTP 400$/)
    assert.equal(asked, 1)
  }
})

test('2000 quotes during the session take no noticeable time: the exchange day is not worked out anew for each', async () => {
  const day = (d: string, c: number) => ({ t: `2026-12-${d}T05:00:00Z`, o: c, h: c, l: c, c, v: 1 })
  const list = Array.from({ length: 2000 }, (_, i) => 'A' + [i % 26, (i / 26) % 26, (i / 676) % 26].map((n) => String.fromCharCode(65 + Math.floor(n))).join(''))
  const body = Object.fromEntries(list.map((s) => [s, { latestTrade: { p: 110, t: '2026-12-22T17:00:00Z' }, dailyBar: day('22', 109), prevDailyBar: day('21', 100) }]))
  setHttp(async () => reply(body))
  await alpacaQuotes(list.slice(0, 1))
  let made = 0
  const real = Intl.DateTimeFormat
  Intl.DateTimeFormat = new Proxy(real, { construct: (T, a) => (made++, new T(...(a as []))) })
  try {
    assert.equal((await alpacaQuotes(list))[list[5]].changePct.toFixed(2), '10.00')
  } finally {
    Intl.DateTimeFormat = real
  }
  assert.ok(made < 10, `${made} formatters`)
})
