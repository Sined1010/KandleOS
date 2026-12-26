import { test, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import { setHttp, fetchHttp } from '../http.ts'
import { secFetch, secUserAgent, type SecCache, type SecOpts } from './client.ts'

afterEach(() => setHttp(fetchHttp))

const reply = (status: number, body: unknown) => ({ status, ok: status < 300, json: async () => body, text: async () => JSON.stringify(body), setCookies: [] })
const now = { t: 1_000_000 }
const memCache = (): SecCache & { m: Map<string, { savedAt: number; body: string }>; writes: string[] } => {
  const m = new Map<string, { savedAt: number; body: string }>()
  const writes: string[] = []
  return { m, writes, read: async (k) => m.get(k) ?? null, write: async (k, b) => void (writes.push(k), m.set(k, { savedAt: now.t, body: b })) }
}
const opts = (cache: SecCache, clock = now): SecOpts & { clock: { t: number } } => ({
  cache,
  now: () => clock.t,
  version: '1.1.0',
  sleep: async (ms) => void (clock.t += ms),
  clock
})

test('secUserAgent', () => {
  assert.equal(secUserAgent('1.1.0'), 'KandleOS/1.1.0 kandleos@proton.me')
})

test('secFetch sends the User-Agent and caches; a fresh entry needs no request, an old one does', async () => {
  let agent = ''
  let n = 0
  setHttp(async (_u, init) => ((agent = init.headers?.['User-Agent'] ?? ''), n++, reply(200, { a: n })))
  const c = memCache()
  const o = opts(c)
  assert.deepEqual(await secFetch('x', 'https://data.sec.gov/x.json', 1000, o), { a: 1 })
  assert.equal(agent, 'KandleOS/1.1.0 kandleos@proton.me')
  assert.deepEqual(await secFetch('x', 'https://data.sec.gov/x.json', 1000, o), { a: 1 })
  assert.equal(n, 1)
  c.m.set([...c.m.keys()][0], { savedAt: o.clock.t - 5000, body: '{"a":0}' })
  assert.deepEqual(await secFetch('x', 'https://data.sec.gov/x.json', 1000, o), { a: 2 })
  assert.equal(c.writes.length, 2)
})

test('secFetch throws on an HTTP error', async () => {
  setHttp(async () => reply(404, {}))
  await assert.rejects(secFetch('y', 'https://data.sec.gov/y.json', 1000, opts(memCache())), /SEC HTTP 404/)
})

test('25 parallel requests: at most 10 per second', async () => {
  const o = opts(memCache())
  const times: number[] = []
  setHttp(async () => (times.push(o.clock.t), reply(200, {})))
  await Promise.all(Array.from({ length: 25 }, (_, i) => secFetch(`p${i}`, `https://data.sec.gov/p${i}.json`, 1000, o)))
  assert.equal(times.length, 25)
  for (const t0 of times) assert.ok(times.filter((t) => t >= t0 && t < t0 + 1000).length <= 10)
})

test('a text answer is shaped and kept', async () => {
  let n = 0
  setHttp(async () => (n++, { ...reply(200, null), text: async () => '<a>7</a>' }))
  const c = memCache()
  const get = () => secFetch('x', 'https://www.sec.gov/x.xml', Infinity, opts(c), (v) => ({ a: Number(/\d/.exec(v as string)?.[0]) }), (text) => text)
  assert.deepEqual(await get(), { a: 7 })
  assert.equal(c.m.get('x')?.body, '{"a":7}')
  assert.deepEqual(await get(), { a: 7 })
  assert.equal(n, 1)
})

test('an answer far above any SEC document is neither taken apart nor cached', async () => {
  const cache = memCache()
  let max = 0
  const long = ' '.repeat(40 * 1024 * 1024 + 1)
  setHttp(async (_u, init) => ((max = init.maxBytes ?? 0), { ...reply(200, null), text: async () => long }))
  let parsed = false
  await assert.rejects(secFetch('big', 'https://x', 1, opts(cache), undefined, () => (parsed = true)), /too large/)
  assert.deepEqual([parsed, cache.writes, max], [false, [], 40 * 1024 * 1024])
})
