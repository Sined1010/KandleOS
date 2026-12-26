import { test, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import { setHttp, fetchHttp } from '../http.ts'
import { homeIsins } from '../isin.ts'
import { isGap } from '../../shared/analysis/asof.ts'
import type { SecCache, SecOpts } from './client.ts'
import { CONCEPT_SIG, cikOf, companyFor } from './company.ts'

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

const usCompany = (symbol: string) => companyFor(symbol, o, async () => assert.fail('no ISIN for a US ticker'))

test('companyFor finds the CIK and reads name, SIC as a number and the facts', async () => {
  written.clear()
  const urls: string[] = []
  setHttp(server(urls))
  const c = await usCompany('msft')
  assert.ok(!isGap(c))
  assert.deepEqual({ ...c, facts: undefined }, { cik: '0000789019', name: 'MICROSOFT CORP', sic: 7372, facts: undefined, annualFilings: [] })
  assert.ok(urls.includes('https://data.sec.gov/submissions/CIK0000789019.json'))
  assert.ok(urls.includes('https://data.sec.gov/api/xbrl/companyfacts/CIK0000789019.json'))
  assert.deepEqual([...written.keys()].sort(), [`facts-0000789019-${CONCEPT_SIG}`, 'sub-0000789019', 'tickers'])
})

test('companyFor writes dots as dashes and reports an unknown symbol', async () => {
  setHttp(server([]))
  const b = await usCompany('BRK.B')
  assert.ok(!isGap(b) && b.cik === '0001067983')
  assert.deepEqual(await usCompany('ZZZZ'), { what: 'Firmendaten', reason: 'Keine SEC-Meldung für dieses Symbol' })
})

test('companyFor turns HTTP errors into a gap', async () => {
  for (const status of [404, 500]) {
    setHttp(server([], status))
    assert.deepEqual(await usCompany('MSFT'), { what: 'Firmendaten', reason: 'Quelle hat nicht geantwortet' })
  }
  // The SEC refuses a request it cannot place: that is not silence.
  for (const status of [403, 429]) {
    setHttp(server([], status))
    assert.deepEqual(await usCompany('MSFT'), { what: 'Firmendaten', reason: `Die SEC hat die Anfrage abgelehnt (Fehler ${status})` })
  }
})


test('companyFor keeps the concept tags of both taxonomies and dei, marks other taxonomies, and keys the cache by the tag list', async () => {
  written.clear()
  const both = { facts: { dei: { EntityCommonStockSharesOutstanding: { units: {} }, EntityPublicFloat: { units: {} } }, 'us-gaap': { Revenues: { units: {} }, Goodwill: { units: {} } }, 'ifrs-full': { ProfitLoss: { units: {} }, Revenues: { units: {} } }, srt: { Revenue: { units: {} } } } }
  setHttp(async (url) => (url.includes('company_tickers') ? reply(200, tickers) : url.includes('submissions') ? reply(200, { sic: '7372' }) : reply(200, both)))
  const c = await companyFor('MSFT', o, async () => assert.fail('no ISIN for a US ticker'))
  assert.ok(!isGap(c))
  assert.deepEqual(c.facts, { dei: { EntityCommonStockSharesOutstanding: { units: {} }, EntityPublicFloat: { units: {} } }, 'us-gaap': { Revenues: { units: {} } }, 'ifrs-full': { ProfitLoss: { units: {} } }, srt: {} })
  assert.match(CONCEPT_SIG, /^[a-z0-9]+$/)
  const saved = written.get(`facts-0000789019-${CONCEPT_SIG}`)
  assert.ok(saved?.includes('ProfitLoss') && !saved.includes('Goodwill'))
})

test('companyfacts 404 for a known CIK → gap "Keine Jahreszahlen bei der SEC", not "Quelle hat nicht geantwortet"', async () => {
  setHttp(async (url) => (url.includes('companyfacts') ? reply(404, {}) : server([])(url)))
  assert.deepEqual(await usCompany('MSFT'), { what: 'Firmendaten', reason: 'Keine Jahreszahlen bei der SEC' })
  setHttp(async (url) => (url.includes('companyfacts') ? reply(500, {}) : server([])(url)))
  assert.deepEqual(await usCompany('MSFT'), { what: 'Firmendaten', reason: 'Quelle hat nicht geantwortet' })
})

test('annualFilings: only annual forms, newest first, junk skipped', async () => {
  const recent = { form: ['8-K', '10-K', '20-F/A', 7, null, '20-F', 'S-1'], filingDate: ['2026-05-01', '2024-02-01', '2025-03-03', '2025-01-01', '2025-01-02', 'kaputt', '2020-01-01'] }
  setHttp(async (url) => (url.includes('submissions') ? reply(200, { name: 'X', filings: { recent } }) : server([])(url)))
  const c = await usCompany('MSFT')
  assert.ok(!isGap(c))
  assert.deepEqual(c.annualFilings, [{ form: '20-F/A', filed: '2025-03-03' }, { form: '10-K', filed: '2024-02-01' }])
  setHttp(async (url) => (url.includes('submissions') ? reply(200, { filings: 'x' }) : server([])(url)))
  const d = await usCompany('MSFT')
  assert.ok(!isGap(d) && d.annualFilings?.length === 0)
})

test('master data of the submissions', async () => {
  const jpm = {
    name: 'JPMORGAN CHASE & CO', sic: '6021', sicDescription: 'National Commercial Banks', ownerOrg: '02 Finance', category: 'Large accelerated filer',
    fiscalYearEnd: '1231', exchanges: ['NYSE', 'NYSE', 'Nasdaq'],
    formerNames: [{ name: 'CHASE MANHATTAN CORP /DE/', from: '1995-01-03T00:00:00.000Z', to: '2000-12-29T00:00:00.000Z' }, { name: 'NEWER NAME', from: '2001-01-01T00:00:00.000Z', to: '2004-07-01T00:00:00.000Z' }, { name: 5, from: 'x', to: 'y' }, { name: 'NO DAYS', from: 'kaputt', to: '2000-01-01' }]
  }
  setHttp(async (url) => (url.includes('submissions') ? reply(200, jpm) : server([])(url)))
  const c = await usCompany('MSFT')
  assert.ok(!isGap(c))
  assert.deepEqual(c.master, {
    industry: 'National Commercial Banks', office: 'Finance', size: 'large', yearEndMonth: 12, exchanges: ['NYSE', 'Nasdaq'],
    formerNames: [{ name: 'NEWER NAME', from: '2001-01-01', to: '2004-07-01' }, { name: 'CHASE MANHATTAN CORP /DE/', from: '1995-01-03', to: '2000-12-29' }]
  })
  // OTC is where another paper of the firm trades; only a firm without a real exchange keeps it.
  for (const [exchanges, want] of [[['NYSE', 'OTC', 'OTC'], ['NYSE']], [['OTC', null], ['OTC']]] as const) {
    setHttp(async (url) => (url.includes('submissions') ? reply(200, { ...jpm, exchanges }) : server([])(url)))
    const e = await usCompany('MSFT')
    assert.ok(!isGap(e))
    assert.deepEqual(e.master?.exchanges, want)
  }
  for (const [category, size] of [['Accelerated filer', 'mid'], ['Non-accelerated filer', 'small']] as const) {
    setHttp(async (url) => (url.includes('submissions') ? reply(200, { ...jpm, category }) : server([])(url)))
    const d = await usCompany('MSFT')
    assert.ok(!isGap(d) && d.master?.size === size)
  }
  setHttp(async (url) => (url.includes('submissions') ? reply(200, { name: 'X', sicDescription: 7, ownerOrg: null, category: 'Smaller reporting company', fiscalYearEnd: '1399', exchanges: [null], formerNames: 'x' }) : server([])(url)))
  const bad = await usCompany('MSFT')
  assert.ok(!isGap(bad))
  assert.equal(bad.master, undefined) // nothing usable: no master at all, so old readers see the old shape
})

const sapServer = (urls: string[]) => async (url: string) => {
  urls.push(url)
  if (url.includes('company_tickers')) return reply(200, tickers)
  if (url.includes('wikidata')) return reply(200, { results: { bindings: [{ cik: { value: '0001000184' }, label: { value: 'SAP' } }] } })
  if (url.includes('submissions')) return reply(200, { name: 'SAP SE', sic: '7372' })
  return reply(200, facts)
}

test('companyFor: a US ticker takes the ticker list, a home listing the ISIN route', async () => {
  const urls: string[] = []
  setHttp(sapServer(urls))
  const us = await companyFor('MSFT', o, async () => assert.fail('no ISIN for a US ticker'))
  assert.ok(!isGap(us) && us.cik === '0000789019')
  const sap = await companyFor('SAP.DE', o, async () => 'DE0007164600')
  assert.ok(!isGap(sap) && sap.cik === '0001000184' && sap.name === 'SAP SE')
  assert.ok(urls.includes('https://data.sec.gov/api/xbrl/companyfacts/CIK0001000184.json'))
  // several ISINs: the first that maps wins, the wrong one first
  const two = await companyFor('SAP.DE', o, async () => ['DE000BAD0001', 'DE0007164600'])
  assert.ok(!isGap(two) && two.cik === '0001000184')
  assert.ok(!isGap(sap) && sap.receipt === undefined)
})

test('companyFor: a home-exchange symbol never takes the US ticker list (GS.PA is not the preferred GS-PA); BRK.B still does', async () => {
  const urls: string[] = []
  const withPreferred = { ...tickers, 2: { cik_str: 886982, ticker: 'GS-PA', title: 'GOLDMAN SACHS GROUP INC' } }
  setHttp(async (url) => (url.includes('company_tickers') ? reply(200, withPreferred) : sapServer(urls)(url)))
  let asked = ''
  const home = await companyFor('GS.PA', o, async (s) => ((asked = s), 'DE0007164600'))
  assert.equal(asked, 'GS.PA')
  assert.ok(!isGap(home) && home.cik === '0001000184')
  const brk = await companyFor('BRK.B', o, async () => assert.fail('a US class share takes no ISIN'))
  assert.ok(!isGap(brk) && brk.cik === '0001067983')
})

test('companyFor: the ISINs of a home listing are kept 30 days per symbol; a failed lookup is not kept', async () => {
  setHttp(sapServer([]))
  const store = new Map<string, { savedAt: number; body: string }>()
  const kept: SecOpts = { ...o, cache: { read: async (k) => store.get(k) ?? null, write: async (k, b) => void store.set(k, { savedAt: clock, body: b }) } }
  let n = 0
  const isinOf = async () => (n++, 'DE0007164600')
  assert.deepEqual(await companyFor('SAP.DE', kept, async () => Promise.reject(new Error('429'))), { what: 'Firmendaten', reason: 'Quelle hat nicht geantwortet' })
  assert.ok(![...store.keys()].some((k) => k.startsWith('isins-')), 'a failed lookup is never cached')
  const a = await companyFor('SAP.DE', kept, isinOf)
  const b = await companyFor('SAP.DE', kept, isinOf)
  assert.ok(!isGap(a) && !isGap(b) && b.cik === '0001000184')
  assert.equal(n, 1)
  assert.ok(store.has('isins-SAP.DE'))
  clock += 31 * 86_400_000
  await companyFor('SAP.DE', kept, isinOf)
  assert.equal(n, 2)
})

test('companyFor: a source that did not answer for one ISIN is not hidden behind a later "no match"', async () => {
  setHttp(async (url) => {
    const u = decodeURIComponent(url)
    if (u.includes('wikidata') && u.includes('DE0007164600')) return reply(500, {})
    if (u.includes('wikidata')) return reply(200, { results: { bindings: [] } })
    return sapServer([])(url)
  })
  assert.deepEqual(await companyFor('SAP.DE', o, async () => ['DE0007164600', 'DE0007236101']), { what: 'Firmendaten', reason: 'Wikidata hat nicht geantwortet' })
})

test('companyFor: a home listing mapped through a US ISIN (a depositary-receipt line) is marked', async () => {
  setHttp(sapServer([]))
  const ads = await companyFor('AHLA.DE', o, async () => 'US01609W1027')
  assert.ok(!isGap(ads) && ads.receipt === true)
  // Only the ISIN that mapped counts: a US ISIN that fails before a home one leaves no mark.
  const home = await companyFor('SAP.DE', o, async () => ['US0000000BAD', 'DE0007164600'])
  assert.ok(!isGap(home) && home.receipt === undefined)
  // A US ticker never takes the ISIN route.
  const us = await companyFor('MSFT', o, async () => assert.fail('no ISIN'))
  assert.ok(!isGap(us) && us.receipt === undefined)
})

test('companyFor: no ISIN → gap', async () => {
  const urls: string[] = []
  setHttp(sapServer(urls))
  // A home listing without a match has one text, whether no ISIN, only invalid ones, or no name match.
  assert.deepEqual(await companyFor('SAP.DE', o, async () => undefined), { what: 'Firmendaten', reason: 'Keine SEC-Meldung gefunden' })
  assert.deepEqual(await companyFor('SAP.DE', o, async () => ['DE000BAD0001']), { what: 'Firmendaten', reason: 'Keine SEC-Meldung gefunden' })
  assert.ok(!urls.some((u) => u.includes('wikidata')))
  assert.deepEqual(await companyFor('SAP.DE', o, async () => Promise.reject(new Error('x'))), { what: 'Firmendaten', reason: 'Quelle hat nicht geantwortet' })
  // Wikidata already silent at the first step, the ISIN of the listing: its own reason, too.
  setHttp(async () => reply(503, {}))
  assert.deepEqual(await companyFor('ASML.AS', o, (s) => homeIsins(s, { sleep: async () => {} })), { what: 'Firmendaten', reason: 'Wikidata hat nicht geantwortet' })
  setHttp(sapServer(urls))
  assert.deepEqual(await companyFor('ZZZZ', o, async () => 'DE0007164600'), { what: 'Firmendaten', reason: 'Keine SEC-Meldung für dieses Symbol' })
})

test('cikOf asks no company facts', async () => {
  const urls: string[] = []
  setHttp(sapServer(urls))
  assert.deepEqual(await cikOf('MSFT', o, async () => assert.fail('no ISIN for a US ticker')), { cik: '0000789019' })
  assert.deepEqual(await cikOf('SAP.DE', o, async () => 'DE0007164600'), { cik: '0001000184', isin: 'DE0007164600' })
  assert.ok(urls.length && !urls.some((u) => u.includes('companyfacts')))
})

test('ISINs that lead to different SEC firms are a gap; the same firm twice, or one that maps, is taken', async () => {
  const ciks: Record<string, string> = { DE0007164600: '1000184', US0378331005: '320193' }
  const names: Record<string, string> = { '0001000184': 'SAP SE', '0000320193': 'APPLE INC' }
  const label: Record<string, string> = { '1000184': 'SAP', '320193': 'Apple' }
  const serve = (map: Record<string, string>) => {
    setHttp(async (u) => {
      const isin = /P946 "(\w+)"/.exec(decodeURIComponent(u))?.[1]
      if (isin) return reply(200, { results: { bindings: map[isin] ? [{ cik: { value: map[isin] }, label: { value: label[map[isin]] } }] : [] } })
      return reply(200, { name: names[/CIK(\d{10})/.exec(u)![1]] })
    })
  }
  const both = async () => ['DE0007164600', 'US0378331005']
  serve(ciks)
  assert.deepEqual(await cikOf('SAP.DE', o, both), { what: 'Firmendaten', reason: 'Keine SEC-Meldung gefunden' })
  serve({ ...ciks, US0378331005: '1000184' })
  assert.deepEqual(await cikOf('SAP.DE', o, both), { cik: '0001000184', isin: 'DE0007164600' })
  serve({ US0378331005: '1000184' })
  assert.deepEqual(await cikOf('SAP.DE', o, both), { cik: '0001000184', isin: 'US0378331005' })
})
