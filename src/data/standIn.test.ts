import { afterEach, beforeEach, test } from 'node:test'
import assert from 'node:assert/strict'
import { alpacaQuotes, useAlpacaKeyStore } from './alpaca.ts'
import { fetchHttp, netError, setHttp } from './http.ts'
import { createStandIn } from './standIn.ts'
import { setLang } from '../shared/i18n.ts'
import type { Quote } from '../shared/types.ts'

setLang('de')
useAlpacaKeyStore(() => ({ id: 'PKABCDEFGHIJ1234567890', secret: 'abcdefghij1234567890abcdefghij1234567890' }), async () => {})

// 2026-11-24, 10:00 in New York (EST).
const START = Date.UTC(2026, 10, 24, 15)
const et = (day: number, h: number, m = 0, s = 0) => Date.UTC(2026, 10, day, h + 5, m, s) / 1000
let now = START
const realNow = Date.now
beforeEach(() => {
  now = START
  Date.now = () => now
})
afterEach(() => {
  Date.now = realNow
  setHttp(fetchHttp)
})

/** The error alpaca.ts itself throws for this answer, so its marks are the real ones. */
async function alpacaError(answer: number | Error): Promise<Error> {
  setHttp(async () => {
    if (answer instanceof Error) throw answer
    return { status: answer, ok: false, json: async () => ({}), text: async () => '', setCookies: [] }
  })
  const e = await alpacaQuotes(['AAPL']).then(() => assert.fail('no error'), (x: Error) => x)
  setHttp(fetchHttp)
  return e
}
const quote = (price: number, time = now / 1000, ext?: number): Quote => ({
  price, changePct: 0, time, ...(ext !== undefined && { ext: { phase: 'post' as const, price, changePct: 0, time: ext } })
})

/** A stand-in with sources that can be switched; counts what each was asked for. */
function setup(alpaca: (list: string[]) => Promise<Record<string, Quote>>, yahoo: (s: string) => Promise<Quote> = async () => quote(100)) {
  const src = { alpaca, yahoo, allowed: true }
  const asked = { alpaca: 0, yahoo: [] as string[] }
  const s = createStandIn({
    allowed: () => src.allowed,
    alpaca: (list) => (asked.alpaca++, src.alpaca(list)),
    yahoo: (sym) => (asked.yahoo.push(sym), src.yahoo(sym))
  })
  return { src, asked, s }
}
const settle = () => new Promise((r) => setImmediate(r))

test('an outage: Yahoo stands in and the reason is named', async () => {
  for (const [answer, reason] of [[netError('timeout'), 'Alpaca nicht erreichbar'], [429, 'Alpaca: Anfragelimit erreicht'], [503, 'Störung bei Alpaca, Fehler 503']] as const) {
    const e = await alpacaError(answer)
    const { s } = setup(() => Promise.reject(e))
    assert.deepEqual(await s.quotes(['AAPL']), { quotes: { AAPL: quote(100) }, error: null, standIn: reason, gone: [] })
  }
})

test('never Yahoo without consent, also when it is withdrawn while Alpaca hangs', async () => {
  const e = await alpacaError(503)
  const a = setup(() => Promise.reject(e))
  a.src.allowed = false
  assert.equal((await a.s.quotes(['AAPL'])).error, 'Störung bei Alpaca, Fehler 503')
  let fail = (_: Error) => {}
  const b = setup(() => new Promise((_, no) => (fail = no)))
  const asking = b.s.quotes(['AAPL'])
  b.src.allowed = false
  fail(e)
  await asking
  assert.deepEqual([...a.asked.yahoo, ...b.asked.yahoo], [])
  assert.equal(b.s.reason(), null)
})

test('an answer (wrong key) or one that cannot be told is no outage', async () => {
  for (const answer of [401, netError('x', 'FileNotFoundException')]) {
    const e = await alpacaError(answer)
    const { s, asked } = setup(() => Promise.reject(e))
    const r = await s.quotes(['AAPL'])
    assert.equal(r.error, e.message)
    assert.equal(r.standIn, null)
    assert.deepEqual(asked.yahoo, [])
  }
})

test('both down, or a value Yahoo does not know either: Alpaca\'s error, and no outage is kept', async () => {
  const e = await alpacaError(503)
  for (const y of [netError('timeout'), new Error('Symbol nicht gefunden')]) {
    const { s } = setup(() => Promise.reject(e), () => Promise.reject(y))
    const r = await s.quotes(['AAPL'])
    assert.equal(r.error, 'Störung bei Alpaca, Fehler 503')
    assert.equal(s.reason(), null)
  }
})

test('Yahoo failing during the outage: the reason as an error; one unknown value is none', async () => {
  const e = await alpacaError(503)
  const { s, src } = setup(() => Promise.reject(e))
  await s.quotes(['AAPL'])
  now += 5000
  src.yahoo = () => Promise.reject(new Error('query1.finance.yahoo.com HTTP 429'))
  assert.deepEqual(await s.quotes(['AAPL']), { quotes: {}, error: 'Störung bei Alpaca, Fehler 503', standIn: null, gone: [] })
  assert.equal(s.reason(), 503)
  now += 5000
  src.yahoo = () => Promise.reject(new Error('Symbol nicht gefunden'))
  assert.equal((await s.quotes(['AAPL'])).standIn, 'Störung bei Alpaca, Fehler 503')
})

test('asks Alpaca again once a minute, one at a time, without holding up Yahoo\'s prices', async () => {
  const e = await alpacaError(503)
  const { s, src, asked } = setup(() => Promise.reject(e))
  await s.quotes(['AAPL'])
  for (let i = 1; i <= 11; i++) {
    now = START + i * 5000
    await s.quotes(['AAPL'])
  }
  assert.equal(asked.alpaca, 1)
  let answer = (_: Record<string, Quote>) => {}
  src.alpaca = () => new Promise((ok) => (answer = ok))
  now = START + 60_000
  assert.equal((await s.quotes(['AAPL'])).standIn, 'Störung bei Alpaca, Fehler 503')
  now = START + 125_000
  await s.quotes(['AAPL'])
  assert.equal(asked.alpaca, 2)
  answer({})
  await settle()
  src.alpaca = async () => ({ AAPL: quote(101) })
  const r = await s.quotes(['AAPL'])
  assert.equal(r.standIn, null)
  assert.equal(r.quotes.AAPL.price, 101)
})

test('a wrong key ends the outage, an answer that cannot be told does not', async () => {
  const [e, unknown, key] = [await alpacaError(503), await alpacaError(netError('x', 'FileNotFoundException')), await alpacaError(401)]
  const { s, src } = setup(() => Promise.reject(e))
  await s.quotes(['AAPL'])
  src.alpaca = () => Promise.reject(unknown)
  now += 60_000
  await s.quotes(['AAPL'])
  await settle()
  assert.equal(s.reason(), 503)
  src.alpaca = () => Promise.reject(key)
  now += 60_000
  await s.quotes(['AAPL'])
  await settle()
  assert.equal(s.reason(), null)
  assert.equal((await s.quotes(['AAPL'])).error, 'Alpaca: API-Key ungültig')
})

test('a request from before the end that fails late starts no new outage', async () => {
  const e = await alpacaError(503)
  const fails: ((e: Error) => void)[] = []
  const { s, src, asked } = setup(() => new Promise((_, no) => fails.push(no)))
  const [first, late] = [s.quotes(['AAPL']), s.quotes(['AAPL'])]
  fails[0](e)
  await first
  src.alpaca = async () => ({})
  now += 60_000
  await s.quotes(['AAPL'])
  await settle()
  const before = asked.yahoo.length
  fails[1](e)
  assert.deepEqual(await late, { quotes: {}, error: null, standIn: null, gone: [] })
  assert.equal(s.reason(), null)
  assert.equal(asked.yahoo.length, before)
})

test('Yahoo\'s pace: about one value a second, each in its turn, also while Yahoo refuses', async () => {
  const e = await alpacaError(503)
  const list = Array.from({ length: 60 }, (_, i) => `S${i}`)
  let calls = 0
  // The first answer starts the outage; from then on Yahoo refuses.
  const { s, asked } = setup(() => Promise.reject(e), () => (calls++ ? Promise.reject(new Error('x HTTP 429')) : Promise.resolve(quote(1))))
  await s.quotes(list)
  assert.equal(asked.yahoo.length, 10)
  for (let i = 1; i <= 10; i++) {
    now += 5000
    await s.quotes(list)
    assert.equal(asked.yahoo.length, 10 + i * 5)
  }
  assert.equal(new Set(asked.yahoo).size, 60)
  now += 600_000
  await s.quotes(list)
  assert.equal(asked.yahoo.length, 120)
})

test('two polls failing at once are one outage and keep the pace', async () => {
  const e = await alpacaError(503)
  const list = Array.from({ length: 60 }, (_, i) => `S${i}`)
  const { s, asked } = setup(() => Promise.reject(e))
  await Promise.all([s.quotes(list), s.quotes(list)])
  assert.ok(asked.yahoo.length <= 11, String(asked.yahoo.length))
})

test('a clock set back stops neither the rounds nor the asking', async () => {
  const e = await alpacaError(503)
  const { s, asked } = setup(() => Promise.reject(e))
  await s.quotes(['AAPL'])
  now -= 3600_000
  await s.quotes(['AAPL'])
  assert.equal(asked.yahoo.length, 2)
  now += 60_000
  await s.quotes(['AAPL'])
  assert.equal(asked.alpaca, 2)
})

test('a value added during the outage is asked next', async () => {
  const e = await alpacaError(503)
  const list = Array.from({ length: 20 }, (_, i) => `S${i}`)
  const { s, asked } = setup(() => Promise.reject(e))
  await s.quotes(list)
  now += 10_000
  await s.quotes(list)
  now += 1000
  await s.quotes([...list, 'NEW'])
  assert.equal(asked.yahoo.at(-1), 'NEW')
})

test('a change of source after the close leaves the alarms alone until the next regular trade', async () => {
  const e = await alpacaError(503)
  const { s, src } = setup(async () => ({ AAPL: quote(229.95, et(24, 0), et(24, 18)) }), async () => quote(230.02, et(24, 16), et(24, 18, 5)))
  await s.quotes(['AAPL'])
  src.alpaca = () => Promise.reject(e)
  const y = (await s.quotes(['AAPL'])).quotes.AAPL
  assert.equal(y.price, 230.02)
  assert.equal(y.held, true)
  // Back to Alpaca, still after the close.
  src.alpaca = async () => ({ AAPL: quote(229.95, et(24, 0), et(24, 18, 30)) })
  now += 60_000
  await s.quotes(['AAPL'])
  await settle()
  assert.equal((await s.quotes(['AAPL'])).quotes.AAPL.held, true)
  src.alpaca = async () => ({ AAPL: quote(231, et(25, 9, 31)) })
  assert.equal((await s.quotes(['AAPL'])).quotes.AAPL.held, undefined)
})

test('during the session the other source\'s price counts at once', async () => {
  const e = await alpacaError(503)
  const { s, src } = setup(async () => ({ AAPL: quote(229, et(24, 9, 58)) }), async () => quote(230, et(24, 10)))
  await s.quotes(['AAPL'])
  src.alpaca = () => Promise.reject(e)
  assert.equal((await s.quotes(['AAPL'])).quotes.AAPL.held, undefined)
})

test('a price older than the one on screen does not replace it, a newer one does', async () => {
  const e = await alpacaError(503)
  const { s, src } = setup(() => Promise.reject(e), async () => quote(230, et(24, 10)))
  await s.quotes(['XYZ'])
  src.alpaca = async () => ({ XYZ: quote(233, et(24, 9, 40)) })
  now += 60_000
  await s.quotes(['XYZ'])
  await settle()
  assert.equal((await s.quotes(['XYZ'])).quotes.XYZ.price, 230)
  src.alpaca = async () => ({ XYZ: quote(231, et(24, 10, 5)) })
  const r = (await s.quotes(['XYZ'])).quotes.XYZ
  assert.deepEqual([r.price, r.held], [231, undefined])
})

test('a value Alpaca has no price for goes from the screen after the outage, once', async () => {
  const e = await alpacaError(503)
  const { s, src } = setup(() => Promise.reject(e))
  await s.quotes(['AAPL', 'ADDYY'])
  src.alpaca = async () => ({ AAPL: quote(1) })
  now += 60_000
  await s.quotes(['AAPL', 'ADDYY'])
  await settle()
  assert.deepEqual((await s.quotes(['AAPL', 'ADDYY'])).gone, ['ADDYY'])
  assert.deepEqual((await s.quotes(['AAPL', 'ADDYY'])).gone, [])
})

test('reset forgets the outage and the prices', async () => {
  const e = await alpacaError(503)
  const { s, src } = setup(() => Promise.reject(e), async () => quote(230, et(24, 16), et(24, 18)))
  await s.quotes(['AAPL'])
  s.reset()
  assert.equal(s.reason(), null)
  src.alpaca = async () => ({ AAPL: quote(229, et(24, 9, 40)) })
  const q = (await s.quotes(['AAPL'])).quotes.AAPL
  assert.deepEqual([q.price, q.held], [229, undefined])
})

test('an answer from before the outage that comes during it does not take the notice off', async () => {
  const e = await alpacaError(503)
  let slow = (_: Record<string, Quote>) => {}
  const { s, src } = setup(() => new Promise((ok) => (slow = ok)))
  const early = s.quotes(['AAPL'])
  src.alpaca = () => Promise.reject(e)
  await s.quotes(['AAPL'])
  slow({ AAPL: quote(1) })
  assert.deepEqual(await early, { quotes: {}, error: null, standIn: 'Störung bei Alpaca, Fehler 503', gone: [] })
})

test('after the close Yahoo\'s closing price fires nothing, also when Alpaca had no after-hours trade', async () => {
  const e = await alpacaError(503)
  // The device clock: right, a Saturday, and an hour behind; Yahoo's closing print after 16:00 or just before it.
  for (const [clock, day] of [[et(24, 17), 24], [et(21, 12), 20], [et(24, 15, 30), 24]] as const) {
    for (const close of [et(day, 16, 0, 1), et(day, 15, 59, 50)]) {
      // Just before 16:00 with a clock behind: nothing tells it from a trade.
      if (clock < close && close % 60 === 50) continue
      now = clock * 1000
      const { s, src } = setup(async () => ({ AAPL: quote(229.95, et(day, 15, 59, 30)) }), async () => quote(230.02, close))
      await s.quotes(['AAPL'])
      src.alpaca = () => Promise.reject(e)
      assert.equal((await s.quotes(['AAPL'])).quotes.AAPL.held, true, `${clock} ${close}`)
      now = et(day === 20 ? 23 : 25, 9, 31) * 1000
      src.yahoo = async () => quote(231, now / 1000)
      assert.equal((await s.quotes(['AAPL'])).quotes.AAPL.held, undefined)
    }
  }
})

test('the first price after a restart fires nothing while the exchange is closed: the alarm may come from the other source', async () => {
  const e = await alpacaError(503)
  now = et(24, 18) * 1000
  const y = setup(() => Promise.reject(e), async () => quote(230.02, et(24, 16, 0, 1)))
  assert.equal((await y.s.quotes(['AAPL'])).quotes.AAPL.held, true)
  const a = setup(async () => ({ AAPL: quote(229.95, et(24, 15, 59, 30)) }))
  assert.equal((await a.s.quotes(['AAPL'])).quotes.AAPL.held, true)
  // Without Yahoo ticked there is no other source.
  const only = setup(async () => ({ AAPL: quote(229.95, et(24, 15, 59, 30)) }))
  only.src.allowed = false
  assert.equal((await only.s.quotes(['AAPL'])).quotes.AAPL.held, undefined)
})

test('a clock set back keeps every value in its turn', async () => {
  const e = await alpacaError(503)
  const list = Array.from({ length: 60 }, (_, i) => `S${i}`)
  const { s, asked } = setup(() => Promise.reject(e))
  const minute = async () => {
    for (let i = 0; i < 13; i++) {
      now += 5000
      await s.quotes(list)
    }
  }
  await minute()
  now -= 3600_000
  asked.yahoo.length = 0
  await minute()
  assert.equal(new Set(asked.yahoo).size, 60)
})

test('a new outage starts with a small round again, and no round is ever the whole list', async () => {
  const e = await alpacaError(503)
  const list = Array.from({ length: 100 }, (_, i) => `S${i}`)
  const { s, src, asked } = setup(() => Promise.reject(e), () => Promise.reject(new Error('x HTTP 503')))
  // Both down for a moment: no outage is kept.
  await s.quotes(list)
  src.alpaca = async () => ({})
  now += 3600_000
  await s.quotes(list)
  src.alpaca = () => Promise.reject(e)
  src.yahoo = async () => quote(1)
  asked.yahoo.length = 0
  await s.quotes(list)
  assert.equal(asked.yahoo.length, 10)
  // The PC slept.
  now += 3600_000
  await s.quotes(list)
  assert.equal(asked.yahoo.length, 70)
})

test('a slow round of Yahoo\'s that comes after the end changes nothing', async () => {
  const e = await alpacaError(503)
  const { s, src } = setup(() => Promise.reject(e))
  await s.quotes(['AAPL', 'SLOW'])
  let slow = (_: Quote) => {}
  src.yahoo = (sym) => (sym === 'SLOW' ? new Promise((ok) => (slow = ok)) : Promise.resolve(quote(100)))
  src.alpaca = async () => ({ AAPL: quote(105), SLOW: quote(5) })
  now += 60_000
  const late = s.quotes(['AAPL', 'SLOW'])
  await settle()
  assert.equal((await s.quotes(['AAPL', 'SLOW'])).quotes.AAPL.price, 105)
  slow(quote(4))
  assert.deepEqual(await late, { quotes: {}, error: null, standIn: null, gone: [] })
})

test('each outage starts with the first of the list (the open chart, the alarms), not where the last one stopped', async () => {
  const e = await alpacaError(503)
  const list = Array.from({ length: 40 }, (_, i) => `V${i}`)
  const { src, asked, s } = setup(() => Promise.reject(e))
  await s.quotes(list)
  src.alpaca = async () => Object.fromEntries(list.map((x) => [x, quote(100)]))
  now += 60_000
  await s.quotes(list)
  await settle()
  assert.equal(s.reason(), null)
  src.alpaca = () => Promise.reject(e)
  asked.yahoo.length = 0
  await s.quotes(list)
  assert.deepEqual(asked.yahoo, list.slice(0, 10))
})
