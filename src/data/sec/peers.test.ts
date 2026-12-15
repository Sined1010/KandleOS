import { test, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import { setHttp, fetchHttp } from '../http.ts'
import { isGap } from '../../shared/analysis/asof.ts'
import { setLang } from '../../shared/i18n.ts'
import type { SecCache, SecOpts } from './client.ts'
import { INDUSTRIES } from './industries.ts'
import { candidatePool, sicOf, tableOf } from './peers.ts'

setLang('de')
afterEach(() => { setHttp(fetchHttp) })

const reply = (status: number, body: unknown) => ({ status, ok: status < 300, json: async () => body, text: async () => JSON.stringify(body), setCookies: [] })
const mem = new Map<string, { savedAt: number; body: string }>()
const cache: SecCache = { read: async (k) => mem.get(k) ?? null, write: async (k, b) => void mem.set(k, { savedAt: clock, body: b }) }
let clock = 1_000_000
const o: SecOpts = { cache, now: () => clock, version: '1.1.0', sleep: async (ms) => void (clock += ms) }

const row = (cik: number, val: unknown) => ({ cik, val, end: '2025-12-31', entityName: 'X' })
const tick = (rows: [number, string][]) => Object.fromEntries(rows.map(([cik_str, ticker], i) => [i, { cik_str, ticker, title: 'T' }]))
type Setup = { rev?: unknown[]; contract?: unknown[]; tickers: unknown; subs?: Record<number, number | 'fail'>; frames?: number; urls?: string[] }
const server = (s: Setup) => async (url: string) => {
  s.urls?.push(url)
  if (url.includes('company_tickers')) return s.tickers === 'fail' ? reply(500, {}) : reply(200, s.tickers)
  if (url.includes('RevenueFromContract')) return s.frames ? reply(s.frames, {}) : reply(200, { data: s.contract ?? [] })
  if (url.includes('/Revenues/')) return s.frames ? reply(s.frames, {}) : reply(200, { data: s.rev ?? [] })
  const m = /submissions\/CIK(\d{10})\.json/.exec(url)
  const v = m && s.subs?.[Number(m[1])]
  return v && v !== 'fail' ? reply(200, { sic: String(v) }) : reply(500, {})
}
const fresh = () => { mem.clear(); clock += 10 * 86_400_000 }
const table = tableOf('3571:1,2,3,4,5;3576:6;3674:7')

test('the larger of both revenue tags counts, zero and negative are out', async () => {
  fresh()
  setHttp(server({ rev: [row(1, 100), row(2, 0), row(3, -5), row(4, '5')], contract: [row(1, 300), row(5, 40)], tickers: tick([[1, 'A'], [2, 'B'], [3, 'C'], [4, 'D'], [5, 'E']]) }))
  const c = await candidatePool(3571, 2025, 100, o, table)
  assert.ok(!isGap(c))
  assert.deepEqual(c.map((x) => [x.cik, x.symbol, x.revenue, x.end, x.sic]).sort(), [['0000000001', 'A', 300, '2025-12-31', 3571], ['0000000005', 'E', 40, '2025-12-31', 3571]])
})

test('preferred-first firms and firms without a ticker are out, BRK-B stays', async () => {
  fresh()
  const rows: [number, string][] = [[1, 'ANG-PD'], [1, 'ANG'], [2, 'W-WT'], [3, 'BRK-B'], [4, 'BF-B']]
  // cik 5 has no ticker at all
  setHttp(server({ rev: [1, 2, 3, 4, 5].map((c) => row(c, 100)), tickers: tick(rows) }))
  const c = await candidatePool(3571, 2025, 100, o, table)
  assert.ok(!isGap(c))
  assert.deepEqual(c.map((x) => x.symbol).sort(), ['BF-B', 'BRK-B'])
})

test('only the same 3-digit industry comes back', async () => {
  fresh()
  setHttp(server({ rev: [row(1, 100), row(6, 100), row(7, 100)], tickers: tick([[1, 'A'], [6, 'F'], [7, 'G']]) }))
  const c = await candidatePool(3571, 2025, 100, o, table)
  assert.ok(!isGap(c))
  assert.deepEqual(c.map((x) => x.symbol).sort(), ['A', 'F'])
})

const missing = (n: number) => Array.from({ length: n }, (_, i) => 1000 + i)
const subsCount = (urls: string[]) => urls.filter((u) => u.includes('submissions')).length

test('a firm missing in the table is asked once and kept 90 days', async () => {
  fresh()
  const urls: string[] = []
  setHttp(server({ rev: [row(1000, 120), row(1001, 1)], tickers: tick([[1000, 'M'], [1001, 'N']]), subs: { 1000: 3571, 1001: 3571 }, urls }))
  const first = await candidatePool(3571, 2025, 100, o, table)
  assert.ok(!isGap(first))
  // 1001 earns 0.01 times: not asked
  assert.deepEqual(first.map((x) => x.symbol), ['M'])
  assert.equal(subsCount(urls), 1)
  clock += 80 * 86_400_000
  // the frames are a day old by now, the industry of 1000 is not
  await candidatePool(3571, 2025, 100, o, table)
  assert.equal(subsCount(urls), 1)
  clock += 20 * 86_400_000
  await candidatePool(3571, 2025, 100, o, table)
  assert.equal(subsCount(urls), 2)
})

test('at most the 30 closest missing firms are asked', async () => {
  fresh()
  const ids = missing(40)
  const urls: string[] = []
  setHttp(server({ rev: ids.map((c, i) => row(c, 1000 + i)), tickers: tick(ids.map((c) => [c, `S${c}`])), subs: Object.fromEntries(ids.map((c) => [c, 3571])), urls }))
  const c = await candidatePool(3571, 2025, 1000, o, table)
  assert.ok(!isGap(c))
  assert.equal(subsCount(urls), 30)
  assert.equal(c.length, 30)
  assert.ok(c.every((x) => x.revenue < 1030))
})

test('one failing submissions answer loses one firm', async () => {
  fresh()
  setHttp(server({ rev: [row(1000, 100), row(1001, 100), row(1, 0)], tickers: tick([[1000, 'M'], [1001, 'N'], [1, 'A']]), subs: { 1000: 'fail', 1001: 3571 } }))
  const c = await candidatePool(3571, 2025, 100, o, table)
  assert.ok(!isGap(c))
  assert.deepEqual(c.map((x) => x.symbol).sort(), ['N'])
})

test('failing frames are a gap without the raw error', async () => {
  fresh()
  setHttp(server({ frames: 503, tickers: tick([]) }))
  const g = await candidatePool(3571, 2025, 100, o, table)
  assert.deepEqual(g, { what: 'Ähnliche Firmen', reason: 'Quelle hat nicht geantwortet' })
  fresh()
  setHttp(server({ rev: [row(1, 1)], tickers: 'fail' }))
  assert.deepEqual(await candidatePool(3571, 2025, 100, o, table), { what: 'Ähnliche Firmen', reason: 'Quelle hat nicht geantwortet' })
})

test('a frames answer without a list of firms is a gap and is asked again, not kept for a day', async () => {
  fresh()
  const good = server({ rev: [row(1, 100)], contract: [row(2, 50)], tickers: tick([[1, 'A'], [2, 'B']]) })
  for (const broken of [{}, { data: 'x' }, { data: null }, [], null]) {
    setHttp(async (url) => (url.includes('RevenueFromContract') ? reply(200, broken) : good(url)))
    assert.deepEqual(await candidatePool(3571, 2025, 100, o, table), { what: 'Ähnliche Firmen', reason: 'Quelle hat nicht geantwortet' }, JSON.stringify(broken))
  }
  setHttp(good)
  const c = await candidatePool(3571, 2025, 100, o, table)
  assert.ok(!isGap(c))
  assert.deepEqual(c.map((x) => x.symbol).sort(), ['A', 'B'])
})

test('frames without any firm are a gap, not an empty pool', async () => {
  fresh()
  setHttp(server({ rev: [], contract: [row(1, 0)], tickers: tick([[1, 'A']]) }))
  assert.deepEqual(await candidatePool(3571, 2025, 100, o, table), { what: 'Ähnliche Firmen', reason: 'Quelle hat nicht geantwortet' })
})

test('sicOf reads the industry, null when the SEC has none', async () => {
  fresh()
  setHttp(async () => reply(200, { sic: '' }))
  assert.equal(await sicOf('0000000001', o), null)
  fresh()
  setHttp(async () => reply(200, { sic: '3571' }))
  assert.equal(await sicOf('0000000001', o), 3571)
})

test('the shipped table knows AAPL 3571 and JPM 6021 and holds at least 3,500 firms', () => {
  const t = tableOf(INDUSTRIES.text)
  assert.equal(t.get(320193), 3571)
  assert.equal(t.get(19617), 6021)
  assert.ok(t.size >= 3500)
  assert.match(INDUSTRIES.date, /^\d{4}-\d{2}-\d{2}$/)
})
