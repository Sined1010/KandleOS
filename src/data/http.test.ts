import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createServer, type IncomingMessage } from 'node:http'
import type { AddressInfo } from 'node:net'
import { t } from '../shared/i18n.ts'
import { askAgain, fetchHttp, http, netError, neverSent, pauseLeft, setHttp } from './http.ts'

async function serve(handler: (req: IncomingMessage, res: import('node:http').ServerResponse) => void) {
  const server = createServer(handler)
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  return { url, close: () => new Promise<void>((r) => server.close(() => r())) }
}

test('fetchHttp sends the given headers and returns the body', async () => {
  let seen: Record<string, unknown> = {}
  const s = await serve((req, res) => {
    seen = req.headers
    res.end('{"ok":1}')
  })
  try {
    const res = await fetchHttp(s.url, { headers: { 'User-Agent': 'Mozilla/5.0', Cookie: 'a=1' }, timeoutMs: 2000 })
    assert.equal(res.status, 200)
    assert.equal(res.ok, true)
    assert.deepEqual(await res.json(), { ok: 1 })
    assert.equal(seen['user-agent'], 'Mozilla/5.0')
    assert.equal(seen.cookie, 'a=1')
  } finally {
    await s.close()
  }
})

test('fetchHttp lists each Set-Cookie as name=value without attributes', async () => {
  const s = await serve((_req, res) => {
    res.setHeader('Set-Cookie', ['a=1; Path=/; HttpOnly', 'b=2; Secure'])
    res.end('')
  })
  try {
    const res = await fetchHttp(s.url, { timeoutMs: 2000 })
    assert.deepEqual(res.setCookies, ['a=1', 'b=2'])
  } finally {
    await s.close()
  }
})

test('fetchHttp with redirect manual reports the redirect instead of following it', async () => {
  const s = await serve((req, res) => {
    if (req.url === '/next') return res.end('followed')
    res.statusCode = 302
    res.setHeader('Location', '/next')
    res.setHeader('Set-Cookie', 'c=3')
    res.end()
  })
  try {
    const res = await fetchHttp(s.url, { redirect: 'manual', timeoutMs: 2000 })
    assert.equal(res.status, 302)
    assert.deepEqual(res.setCookies, ['c=3'])
  } finally {
    await s.close()
  }
})

test('fetchHttp gives up after the time limit', async () => {
  const s = await serve(() => {})
  try {
    await assert.rejects(fetchHttp(s.url, { timeoutMs: 50 }))
  } finally {
    await s.close()
  }
})

test('a request without any answer fails like fetch: TypeError, a timeout as TimeoutError, offline in plain words', () => {
  const offline = netError('Unable to resolve host "query1.finance.yahoo.com": No address associated with hostname')
  assert.equal(offline.name, 'TypeError')
  assert.equal(offline.message, t('Keine Internetverbindung'))
  assert.equal(netError('socket timeout').name, 'TimeoutError')
  const other = netError('SSL handshake aborted')
  assert.equal(other.name, 'TypeError')
  assert.equal(other.message, 'SSL handshake aborted')
  const cert = netError('SSLHandshakeException: no trust', 'SSLHandshakeException')
  assert.deepEqual([cert.name, cert.message], ['TypeError', 'SSLHandshakeException: no trust'])
})

test('a failed request is never silent and a slow server is no missing internet (Capacitor sends the Java class as code)', () => {
  const empty = netError('')
  assert.equal(empty.name, 'TypeError')
  assert.equal(empty.message, t('Keine Antwort vom Server'))
  const slow = netError('failed to connect to query1.finance.yahoo.com/1.2.3.4 (port 443) after 10000ms', 'SocketTimeoutException')
  assert.equal(slow.name, 'TimeoutError')
  assert.equal(slow.message, t('Keine Antwort vom Server'))
  assert.equal(netError('', 'UnknownHostException').message, t('Keine Internetverbindung'))
})

test('a connection cut on the way is no missing internet, and never shows Android\'s own words', () => {
  for (const [text, code] of [['Software caused connection abort', 'SocketException'], ['unexpected end of stream on com.android.okhttp.Address@1f', 'IOException'], ['Connection reset', 'SocketException']]) {
    const e = netError(text, code)
    assert.equal(e.message, t('Keine Antwort vom Server'), text)
    assert.equal(e.name, 'TypeError')
    // The pairing page reads these.
    assert.equal(e.cause, `${code}: ${text}`)
  }
})

test('neverSent: only when the request surely never left, on the phone and on the PC', () => {
  for (const e of [
    netError('', 'UnknownHostException'),
    netError('Unable to resolve host "x": No address associated with hostname'),
    netError('failed to connect to x/1.2.3.4 (port 443) after 10000ms', 'SocketTimeoutException'),
    netError('connect failed: ENETUNREACH (Network is unreachable)', 'ConnectException'),
    new Error('x', { cause: 'net::ERR_INTERNET_DISCONNECTED' }),
    new Error('x', { cause: 'net::ERR_CONNECTION_REFUSED' }),
    new Error('x', { cause: 'net::ERR_CONNECTION_TIMED_OUT' }),
    new Error('x', { cause: 'net::ERR_CERT_AUTHORITY_INVALID' }),
    new Error('x', { cause: 'net::ERR_PROXY_CONNECTION_FAILED' }),
    netError('Handshake failed', 'SSLHandshakeException')
  ]) assert.equal(neverSent(e), true, String(e.cause))
  for (const e of [
    netError('timeout', 'SocketTimeoutException'),
    netError('Software caused connection abort', 'SocketException'),
    netError('unexpected end of stream', 'IOException'),
    netError(''),
    new Error('x', { cause: 'net::ERR_CONNECTION_RESET' }),
    new Error('x', { cause: 'net::ERR_TIMED_OUT' }),
    new Error('x', { cause: 'net::ERR_SSL_PROTOCOL_ERROR' }),
    netError('Read error: ssl=0x7', 'SSLException'),
    // An answer, so it did go out.
    netError('https://api.openai.com/v1/chat/completions', 'FileNotFoundException'),
    new Error('failed to connect'),
    null
  ]) assert.equal(neverSent(e), false, String(e?.cause))
})

test('a 4xx without a body (Android: FileNotFoundException) is an answer, not the source failing', () => {
  assert.equal(netError('https://query1.finance.yahoo.com/v8/finance/chart/NOSUCH', 'FileNotFoundException').name, 'Error')
})

test('"too many requests" (429) pauses that server, 30 s doubling up to 5 min, until it answers normally again', async () => {
  const asked: string[] = []
  let status = 429
  setHttp(async (url) => {
    asked.push(new URL(url).host)
    return { status, ok: status === 200, json: async () => ({}), text: async () => '', setCookies: [] }
  })
  const real = Date.now
  let now = 1_000_000
  Date.now = () => now
  try {
    const yahoo = 'https://query1.finance.yahoo.com/v8/finance/chart/AAPL'
    assert.equal((await http(yahoo, { timeoutMs: 1 })).status, 429)
    // Paused: answered here with 429, without asking; another server is not held up.
    assert.equal((await http(yahoo, { timeoutMs: 1 })).status, 429)
    await http('https://data.alpaca.markets/v2/x', { timeoutMs: 1 })
    assert.deepEqual(asked, ['query1.finance.yahoo.com', 'data.alpaca.markets'])
    now += 30_000
    await http(yahoo, { timeoutMs: 1 }) // asked again, refused again: now 60 s
    now += 59_000
    await http(yahoo, { timeoutMs: 1 })
    assert.equal(asked.filter((h) => h.startsWith('query1')).length, 2)
    now += 1_000
    status = 200
    assert.equal((await http(yahoo, { timeoutMs: 1 })).status, 200)
    status = 429
    await http(yahoo, { timeoutMs: 1 }) // a fresh refusal starts at 30 s again
    now += 30_000
    await http(yahoo, { timeoutMs: 1 })
    assert.equal(asked.filter((h) => h.startsWith('query1')).length, 5)
    for (let i = 0; i < 10; i++) {
      now += 300_000
      await http(yahoo, { timeoutMs: 1 })
    }
    // Capped at 5 min: every 5 min it is asked once.
    assert.equal(asked.filter((h) => h.startsWith('query1')).length, 15)
  } finally {
    Date.now = real
    setHttp(fetchHttp)
  }
})

test('a slow answer to a request sent before the 429 does not lift the new pause', async () => {
  const asked: string[] = []
  setHttp(async (url) => {
    asked.push(url)
    if (url.endsWith('slow')) await new Promise((r) => setTimeout(r, 20))
    const status = url.endsWith('slow') ? 200 : 429
    return { status, ok: status === 200, json: async () => ({}), text: async () => '', setCookies: [] }
  })
  try {
    const y = 'https://query1.finance.yahoo.com/'
    await Promise.all([http(y + 'slow', { timeoutMs: 1 }), http(y + 'fast', { timeoutMs: 1 })])
    assert.equal((await http(y + 'next', { timeoutMs: 1 })).status, 429)
    assert.equal(asked.length, 2)
  } finally {
    setHttp(fetchHttp)
  }
})

test('the pause counts per key: a new Finnhub or Alpaca key is asked at once', async () => {
  let asked = 0
  setHttp(async () => {
    asked++
    return { status: 429, ok: false, json: async () => ({}), text: async () => '', setCookies: [] }
  })
  try {
    const f = 'https://finnhub.io/api/v1/quote?symbol=AAPL'
    await http(f, { headers: { 'X-Finnhub-Token': 'key-a' }, timeoutMs: 1 })
    await http(f, { headers: { 'X-Finnhub-Token': 'key-a' }, timeoutMs: 1 })
    await http(f, { headers: { 'X-Finnhub-Token': 'key-b' }, timeoutMs: 1 })
    await http('https://data.alpaca.markets/v2/x', { headers: { 'APCA-API-KEY-ID': 'a' }, timeoutMs: 1 })
    await http('https://data.alpaca.markets/v2/x', { headers: { 'APCA-API-KEY-ID': 'b' }, timeoutMs: 1 })
    assert.equal(asked, 4)
  } finally {
    setHttp(fetchHttp)
  }
})

test('a clock set back does not stretch the pause', async () => {
  let asked = 0
  setHttp(async () => {
    asked++
    return { status: 429, ok: false, json: async () => ({}), text: async () => '', setCookies: [] }
  })
  const real = Date.now
  let now = 10_000_000
  Date.now = () => now
  try {
    const y = 'https://query1.finance.yahoo.com/x'
    await http(y, { timeoutMs: 1 })
    now -= 3_600_000
    await http(y, { timeoutMs: 1 })
    assert.equal(asked, 2)
  } finally {
    Date.now = real
    setHttp(fetchHttp)
  }
})

test('a pause long over starts again at 30 s, not at its old doubled length', async () => {
  let asked = 0
  setHttp(async () => {
    asked++
    return { status: 429, ok: false, json: async () => ({}), text: async () => '', setCookies: [] }
  })
  const real = Date.now
  let now = 10_000_000
  Date.now = () => now
  try {
    const y = 'https://query1.finance.yahoo.com/x'
    await http(y, { timeoutMs: 1 }) // 30 s
    now += 30_000
    await http(y, { timeoutMs: 1 }) // 60 s
    now += 3_600_000
    await http(y, { timeoutMs: 1 }) // hours later: 30 s again
    now += 30_000
    await http(y, { timeoutMs: 1 })
    assert.equal(asked, 4)
  } finally {
    Date.now = real
    setHttp(fetchHttp)
  }
})

test('pauseLeft says how long http() still answers a server with 429 itself', async () => {
  setHttp(async () => ({ status: 429, ok: false, json: async () => ({}), text: async () => '', setCookies: [] }))
  const real = Date.now
  let now = 20_000_000
  Date.now = () => now
  try {
    const a = 'https://api.anthropic.com/v1/messages'
    assert.equal(pauseLeft(a), 0)
    await http(a, { timeoutMs: 1 })
    assert.equal(pauseLeft(a), 30_000)
    now += 10_000
    assert.equal(pauseLeft(a), 20_000)
    // Another server, or the same server with its own key, is not paused.
    assert.equal(pauseLeft('https://api.openai.com/v1/chat/completions'), 0)
    assert.equal(pauseLeft(a, { 'X-Finnhub-Token': 'k' }), 0)
    // A clock set back: http() would ask again, so no pause is left.
    now -= 3_600_000
    assert.equal(pauseLeft(a), 0)
  } finally {
    Date.now = real
    setHttp(fetchHttp)
  }
})

test('askAgain: a brief outage (5xx) is asked twice more, a refusal or a request that hung never', async () => {
  const run = async (errors: Error[]) => {
    const waits: number[] = []
    let asked = 0
    const got = await askAgain(async () => {
      const e = errors[asked++]
      if (e) throw e
      return 'ok'
    }, async (ms) => void waits.push(ms)).catch((e: Error) => e.message)
    return { got, asked, waits }
  }
  const down = new Error('query1.finance.yahoo.com HTTP 502')
  assert.deepEqual(await run([]), { got: 'ok', asked: 1, waits: [] })
  assert.deepEqual(await run([down, down]), { got: 'ok', asked: 3, waits: [1500, 3000] })
  assert.deepEqual(await run([down, down, down]), { got: down.message, asked: 3, waits: [1500, 3000] })
  // Asking a hanging source again would eat the phone's 60 s for the similar companies, and all of them would be lost.
  assert.equal((await run([netError('timeout')])).asked, 1)
  for (const refusal of ['query1.finance.yahoo.com HTTP 429', 'query1.finance.yahoo.com HTTP 401', 'Symbol nicht gefunden']) assert.equal((await run([new Error(refusal)])).asked, 1, refusal)
})

test('fetchHttp stops reading an answer past its limit and hangs up; one just under it comes complete', async () => {
  let hungUp!: () => void
  const gone = new Promise<void>((r) => (hungUp = r))
  const s = await serve((req, res) => {
    // Three bytes a sign, sent in odd pieces: a sign cut in two must come out whole.
    if (req.url === '/ok') {
      const all = Buffer.from('€'.repeat(300))
      res.write(all.subarray(0, 100))
      return void res.end(all.subarray(100))
    }
    res.on('close', hungUp)
    const piece = Buffer.alloc(16_384, 0x20)
    const more = () => {
      while (!res.destroyed && res.write(piece));
    }
    res.on('drain', more)
    more()
  })
  try {
    assert.equal(await (await fetchHttp(s.url + '/ok', { timeoutMs: 5000, maxBytes: 900 })).text(), '€'.repeat(300))
    await assert.rejects(fetchHttp(s.url + '/ok', { timeoutMs: 5000, maxBytes: 899 }).then((r) => r.text()), /too large/)
    await assert.rejects(fetchHttp(s.url, { timeoutMs: 5000, maxBytes: 100_000 }).then((r) => r.json()), /too large/)
    await gone
  } finally {
    await s.close()
  }
})
