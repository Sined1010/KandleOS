import { test, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import { setHttp, fetchHttp } from '../http.ts'
import { isGap } from '../../shared/analysis/asof.ts'
import { setLang } from '../../shared/i18n.ts'
import type { SecCache, SecOpts } from './client.ts'
import { cikForIsin, simpleName } from './foreign.ts'

setLang('de')
afterEach(() => setHttp(fetchHttp))

const reply = (status: number, body: unknown) => ({ status, ok: status < 300, json: async () => body, text: async () => JSON.stringify(body), setCookies: [] })
const store = new Map<string, { savedAt: number; body: string }>()
const writes = new Array<string>()
let clock = 1_000_000
const cache: SecCache = { read: async (k) => store.get(k) ?? null, write: async (k, b) => void (writes.push(k), store.set(k, { savedAt: clock, body: b })) }
const o: SecOpts = { cache, now: () => clock, version: '1.1.0', sleep: async (ms) => void (clock += ms) }
const reset = () => (store.clear(), (writes.length = 0))

const row = (cik: string, label: string) => ({ cik: { value: cik }, label: { value: label } })
/** Fake Wikidata and SEC; `names` maps a 10-digit CIK to the SEC name. */
const fake = (rows: unknown[], names: Record<string, string>, seen: string[] = []) => async (url: string, init: { headers?: Record<string, string> }) => {
  seen.push(url)
  if (url.includes('wikidata')) {
    assert.equal(init.headers?.['User-Agent'], 'KandleOS (https://github.com/Sined1010/kandleos)')
    return reply(200, { results: { bindings: rows } })
  }
  const cik = /CIK(\d{10})\.json/.exec(url)?.[1] ?? ''
  return names[cik] ? reply(200, { name: names[cik] }) : reply(404, {})
}

test('simpleName strips legal forms', () => {
  assert.equal(simpleName('SAP SE'), simpleName('SAP'))
  assert.equal(simpleName('ASML HOLDING NV'), simpleName('ASML Holding N.V.'))
  assert.equal(simpleName('TAIWAN SEMICONDUCTOR MANUFACTURING CO LTD'), simpleName('Taiwan Semiconductor Manufacturing Company Limited'))
  assert.notEqual(simpleName('Siemens'), simpleName('Siemens Healthineers AG'))
  assert.equal(simpleName('NESTLE SA'), simpleName('Nestlé'))
})

test('a CIK counts only when a name matches the SEC name', async () => {
  reset()
  // P5531 comes padded, as a string
  setHttp(fake([row('0001000184', 'SAP')], { '0001000184': 'SAP SE' }))
  assert.equal(await cikForIsin('DE0007164600', o), '0001000184')
  assert.ok(writes.includes('isin-DE0007164600'))
})

test('a name mismatch gives no mapping and is cached 30 days', async () => {
  reset()
  const seen: string[] = []
  setHttp(fake([row('353278', 'Novo Nordisk Subsidiary')], { '0000353278': 'NOVO NORDISK A S' }, seen))
  const g = await cikForIsin('DK0062498333', o)
  assert.ok(isGap(g))
  assert.match(g.reason, /keine SEC-Meldung gefunden/i)
  const n = seen.length
  clock += 29 * 86_400_000
  assert.ok(isGap(await cikForIsin('DK0062498333', o)))
  assert.equal(seen.length, n)
  clock += 2 * 86_400_000
  assert.ok(isGap(await cikForIsin('DK0062498333', o)))
  assert.ok(seen.length > n)
})

test('a failed fetch is not cached', async () => {
  reset()
  setHttp(async () => reply(500, {}))
  assert.ok(isGap(await cikForIsin('DE0007164600', o)))
  assert.equal(writes.length, 0)
  // a SEC failure after a Wikidata hit is a fetch error too
  const sap = fake([row('1000184', 'SAP')], { '0001000184': 'SAP SE' })
  setHttp(async (u, i) => (u.includes('submissions') ? reply(500, {}) : sap(u, i)))
  const g = await cikForIsin('DE0007164600', o)
  assert.ok(isGap(g))
  assert.match(g.reason, /Quelle hat nicht geantwortet/)
  assert.ok(!writes.includes('isin-DE0007164600'))
})

test('a 404 on one candidate (a wrong CIK in Wikidata) is no name: the next candidate is tried', async () => {
  reset()
  const seen: string[] = []
  // CIK 1 sorts first and is unknown to the SEC.
  setHttp(fake([row('1', 'SAP'), row('1000184', 'SAP')], { '0001000184': 'SAP SE' }, seen))
  assert.equal(await cikForIsin('DE0007164600', o), '0001000184')
  assert.ok(seen.some((u) => u.includes('CIK0000000001')))
  // Only unknown CIKs: no mapping, but not kept (a 404 may be passing); a real name mismatch beside one is kept.
  reset()
  setHttp(fake([row('1', 'SAP')], {}))
  const g = await cikForIsin('DE0007164600', o)
  assert.ok(isGap(g))
  assert.match(g.reason, /keine SEC-Meldung gefunden/i)
  assert.ok(!writes.includes('isin-DE0007164600'))
  setHttp(fake([row('1', 'SAP'), row('2', 'SAP')], { '0000000002': 'OTHER AG' }))
  assert.ok(isGap(await cikForIsin('DE0007164600', o)))
  assert.ok(writes.includes('isin-DE0007164600'))
})

test('Wikidata 502 is tried once more', async () => {
  reset()
  let n = 0
  const ok = fake([row('1000184', 'SAP')], { '0001000184': 'SAP SE' })
  setHttp(async (u, i) => (u.includes('wikidata') && n++ === 0 ? reply(502, {}) : ok(u, i)))
  assert.equal(await cikForIsin('DE0007164600', o), '0001000184')
})

// SAP.DE, 20.12.: a 429 took all company data from the report. http() itself answers 429 during its pause, so the retry waits it out.
test('Wikidata 429 is tried once more after the pause; a second one names Wikidata as the reason', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 1_000_000 })
  const wait: SecOpts = { ...o, sleep: async (ms) => t.mock.timers.tick(ms) }
  reset()
  let n = 0
  const ok = fake([row('1000184', 'SAP')], { '0001000184': 'SAP SE' })
  setHttp(async (u, i) => (u.includes('wikidata') && n++ === 0 ? reply(429, {}) : ok(u, i)))
  assert.equal(await cikForIsin('DE0007164600', wait), '0001000184')
  reset()
  let asked = 0
  setHttp(async () => (asked++, reply(429, {})))
  const g = await cikForIsin('DE0007164600', wait)
  assert.ok(isGap(g))
  assert.equal(g.reason, 'Wikidata hat nicht geantwortet')
  assert.equal(asked, 2)
  assert.equal(writes.length, 0)
  // A longer pause than the first step (it was refused before) is not waited for.
  const before = Date.now()
  assert.ok(isGap(await cikForIsin('DE0007164600', wait)))
  assert.deepEqual([asked, Date.now()], [2, before])
})

test('at most three candidates are checked', async () => {
  reset()
  const seen: string[] = []
  const rows = ['1', '2', '3', '4'].map((c) => row(c, 'SAP'))
  setHttp(fake(rows, { '0000000001': 'A1', '0000000002': 'A2', '0000000003': 'A3', '0000000004': 'SAP SE' }, seen))
  assert.ok(isGap(await cikForIsin('DE0007164600', o)))
  assert.equal(seen.filter((u) => u.includes('submissions')).length, 3)
})

test('an invalid ISIN is never looked up nor cached', async () => {
  reset()
  setHttp(async () => assert.fail('no fetch'))
  for (const bad of ['DE000BAD0001', 'DE0007164601', '"} . ?x ?y ?z', '']) {
    const g = await cikForIsin(bad, o)
    assert.ok(isGap(g))
    assert.match(g.reason, /keine SEC-Meldung gefunden/i)
  }
  assert.equal(writes.length, 0)
})

test('a name that is only a legal form never matches', async () => {
  reset()
  assert.equal(simpleName('Holding AG'), '')
  setHttp(fake([row('1000184', 'Holding AG')], { '0001000184': 'HOLDING SE' }))
  const g = await cikForIsin('DE0007164600', o)
  assert.ok(isGap(g))
  assert.match(g.reason, /keine SEC-Meldung gefunden/i)
})

test('two SEC firms whose names both fit are a contradiction: no mapping, whichever number is lower', async () => {
  reset()
  // The item can be edited by anyone: name and number of another firm beside the real ones.
  setHttp(fake([row('19617', 'JPMorgan Chase'), row('1000184', 'SAP')], { '0000019617': 'JPMORGAN CHASE & CO', '0001000184': 'SAP SE' }))
  assert.ok(isGap(await cikForIsin('DE0007164600', o)))
  assert.ok(writes.includes('isin-DE0007164600'))
})
