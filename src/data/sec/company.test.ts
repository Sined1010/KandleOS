import { test, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import { setHttp, fetchHttp } from '../http.ts'
import { isGap } from '../../shared/analysis/asof.ts'
import type { SecCache, SecOpts } from './client.ts'
import { CONCEPT_SIG, conceptCompany, secCompany } from './company.ts'

import { setLang } from '../../shared/i18n.ts'
setLang('de')
afterEach(() => { setHttp(fetchHttp) })

const reply = (status: number, body: unknown) => ({ status, ok: status < 300, json: async () => body, text: async () => JSON.stringify(body), setCookies: [] })
const written = new Map<string, string>()
const cache: SecCache = { read: async () => null, write: async (k, b) => void written.set(k, b) }
let clock = 1_000_000
const o: SecOpts = { cache, now: () => clock, version: '1.1.0', sleep: async (ms) => void (clock += ms) }

const tickers = { 0: { cik_str: 789019, ticker: 'MSFT', title: 'MICROSOFT CORP' }, 1: { cik_str: 1067983, ticker: 'BRK-B', title: 'BERKSHIRE' } }
const facts = { cik: 789019, entityName: 'MICROSOFT CORP', facts: { dei: { EntityCommonStockSharesOutstanding: { units: {} } }, 'us-gaap': { Revenues: { units: { USD: [] } }, Assets: { units: { USD: [] } } } } }
const server = (urls: string[], status = 200) => async (url: string) => {
  urls.push(url)
  if (url.includes('company_tickers')) return reply(status, tickers)
  if (url.includes('submissions')) return reply(status, { name: 'MICROSOFT CORP', sic: '7372' })
  return reply(status, facts)
}

test('secCompany finds the CIK and reads name, SIC as a number and the facts', async () => {
  written.clear()
  const urls: string[] = []
  setHttp(server(urls))
  const c = await secCompany('msft', o)
  assert.ok(!isGap(c))
  assert.deepEqual({ ...c, facts: undefined }, { cik: '0000789019', name: 'MICROSOFT CORP', sic: 7372, facts: undefined })
  assert.ok(urls.includes('https://data.sec.gov/submissions/CIK0000789019.json'))
  assert.ok(urls.includes('https://data.sec.gov/api/xbrl/companyfacts/CIK0000789019.json'))
  assert.deepEqual([...written.keys()].sort(), ['facts-0000789019', 'sub-0000789019', 'tickers'])
})

test('secCompany writes dots as dashes and reports an unknown symbol', async () => {
  setHttp(server([]))
  const b = await secCompany('BRK.B', o)
  assert.ok(!isGap(b) && b.cik === '0001067983')
  assert.deepEqual(await secCompany('ZZZZ', o), { what: 'Firmendaten', reason: 'Keine SEC-Meldung für dieses Symbol' })
})

test('secCompany turns HTTP errors into a gap', async () => {
  for (const status of [404, 500]) {
    setHttp(server([], status))
    assert.deepEqual(await secCompany('MSFT', o), { what: 'Firmendaten', reason: 'Quelle hat nicht geantwortet' })
  }
})

test('keep removes all other tags before saving', async () => {
  written.clear()
  setHttp(server([]))
  const c = await secCompany('MSFT', o, (_tx, tag) => tag === 'Revenues')
  assert.ok(!isGap(c))
  assert.deepEqual(Object.keys((c.facts as any)['us-gaap']), ['Revenues'])
  // A taxonomy stays as an empty marker, so normalize still tells an IFRS filer from one without figures.
  assert.deepEqual((c.facts as any).dei, {})
  const saved = written.get('facts-0000789019')!
  assert.ok(saved.includes('Revenues') && !saved.includes('Assets') && !saved.includes('EntityCommon'))
})

test('conceptCompany keeps the concept tags and dei, marks other taxonomies, and keys the cache by the tag list', async () => {
  written.clear()
  const both = { facts: { dei: { EntityCommonStockSharesOutstanding: { units: {} }, EntityPublicFloat: { units: {} } }, 'us-gaap': { Revenues: { units: {} }, Goodwill: { units: {} } }, 'ifrs-full': { ProfitLoss: { units: {} } } } }
  setHttp(async (url) => (url.includes('company_tickers') ? reply(200, tickers) : url.includes('submissions') ? reply(200, { sic: '7372' }) : reply(200, both)))
  const c = await conceptCompany('MSFT', o)
  assert.ok(!isGap(c))
  assert.deepEqual(c.facts, { dei: { EntityCommonStockSharesOutstanding: { units: {} }, EntityPublicFloat: { units: {} } }, 'us-gaap': { Revenues: { units: {} } }, 'ifrs-full': {} })
  assert.match(CONCEPT_SIG, /^[a-z0-9]+$/)
  assert.ok(written.has(`facts-0000789019-${CONCEPT_SIG}`))
})
