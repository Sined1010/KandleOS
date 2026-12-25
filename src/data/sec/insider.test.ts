import { test, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import { setHttp, fetchHttp } from '../http.ts'
import { isGap } from '../../shared/analysis/asof.ts'
import type { SecOpts } from './client.ts'
import { companyFor } from './company.ts'
import { FORM4_MAX, secInsider } from './insider.ts'

import { setLang } from '../../shared/i18n.ts'
setLang('de')
afterEach(() => setHttp(fetchHttp))

const DAY = 86_400
const asOf = Date.parse('2026-12-15T21:00:00Z') / 1000
/** The calendar day `n` days before the cut-off. */
const ago = (n: number): string => new Date((asOf - n * DAY) * 1000).toISOString().slice(0, 10)

const TICKERS = { 0: { cik_str: 111, ticker: 'AAA', title: 'ALPHA' }, 1: { cik_str: 222, ticker: 'BBB', title: 'BETA' } }
type F = { filed: string; form?: string; nr?: string; doc?: string; issuer?: number; owner?: number; amends?: string; side?: 'P' | 'S'; /** day of the trade, else the filing day */ day?: string }
const xml = (f: F): string => `<?xml version="1.0"?><ownershipDocument><documentType>${f.form ?? '4'}</documentType>
  ${f.amends ? `<dateOfOriginalSubmission>${f.amends}</dateOfOriginalSubmission>` : ''}
  <issuer><issuerCik>${f.issuer ?? 111}</issuerCik></issuer>
  <reportingOwner><reportingOwnerId><rptOwnerCik>${f.owner ?? 1}</rptOwnerCik><rptOwnerName>Muster Max</rptOwnerName></reportingOwnerId>
  <reportingOwnerRelationship><isDirector>1</isDirector></reportingOwnerRelationship></reportingOwner><aff10b5One>0</aff10b5One>
  <nonDerivativeTable><nonDerivativeTransaction><transactionCoding><transactionCode>${f.side ?? 'S'}</transactionCode></transactionCoding>
  <transactionDate><value>${f.day ?? f.filed}</value></transactionDate>
  <transactionAmounts><transactionShares><value>10</value></transactionShares><transactionPricePerShare><value>2</value></transactionPricePerShare></transactionAmounts>
  </nonDerivativeTransaction></nonDerivativeTable></ownershipDocument>`

const nrOf = (i: number): string => `0000000001-26-${String(i).padStart(6, '0')}`
/** Numbers the filings and gives each its own owner, unless the test names them. */
const numbered = (l: F[]): (F & { nr: string; owner: number })[] => l.map((f, i) => ({ owner: i + 1, nr: nrOf(i + 1), ...f }))
const arrays = (l: F[], annual: [string, string][] = []) => ({
  form: [...l.map((f) => f.form ?? '4'), ...annual.map((a) => a[0])],
  filingDate: [...l.map((f) => f.filed), ...annual.map((a) => a[1])],
  accessionNumber: [...l.map((f) => f.nr), ...annual.map(() => '0000000111-20-000001')],
  primaryDocument: [...l.map((f) => f.doc ?? 'xslF345X06/form4.xml'), ...annual.map(() => 'report.htm')]
})

// One clock for all tests: the throttle keeps its time stamps between them.
let clock = asOf * 1000
/** A firm's list reaches back to its 10-K long ago, unless the test says otherwise. */
function setup(list: F[], over: { annual?: [string, string][]; files?: unknown; pages?: Record<string, F[]>; lists?: Record<string, unknown>; /** ms each filing takes */ slow?: number } = {}) {
  const filings = numbered(list)
  const pages = over.pages ?? {}
  const byNr = new Map([...filings, ...Object.values(pages).flat()].map((f) => [f.nr!.replace(/-/g, ''), f]))
  const recent = arrays(filings, over.annual ?? [['10-K', '2020-01-01']])
  const asked: string[] = []
  const broken = new Set<string>()
  const answer = (status: number, body: string) => ({ status, ok: status < 300, json: async () => JSON.parse(body), text: async () => body, setCookies: [] })
  setHttp(async (url) => {
    asked.push(url)
    if (url.includes('company_tickers')) return answer(200, JSON.stringify(TICKERS))
    const page = /submissions\/(CIK\d+-submissions-\d+)\.json$/.exec(url)?.[1]
    if (page) return pages[page] ? answer(200, JSON.stringify(arrays(pages[page]))) : answer(404, '')
    const cik = /submissions\/CIK(\d+)\.json$/.exec(url)?.[1]
    if (cik) return answer(200, JSON.stringify(over.lists?.[cik] ?? { filings: { recent, files: over.files ?? [] } }))
    const nr = /^https:\/\/www\.sec\.gov\/Archives\/edgar\/data\/\d+\/(\d{18})\/form4\.xml$/.exec(url)?.[1]
    const f = nr && byNr.get(nr)
    if (f) clock += over.slow ?? 0
    if (url.includes('companyfacts')) return answer(200, JSON.stringify({ entityName: 'ALPHA', facts: {} }))
    if (!f || broken.has(f.nr!)) return answer(500, 'secret detail')
    return answer(200, xml(f))
  })
  const store = new Map<string, { savedAt: number; body: string }>()
  const o: SecOpts = {
    cache: { read: async (k) => store.get(k) ?? null, write: async (k, b) => void store.set(k, { savedAt: clock, body: b }) },
    now: () => clock, version: 'dev', sleep: async (ms) => void (clock += ms)
  }
  const run = (at = asOf, symbol = 'AAA') => secInsider(symbol, at, o, async () => undefined)
  const loaded = () => asked.filter((u) => u.includes('/Archives/')).length
  return { run, asked, loaded, store, broken, filings, o }
}

const SILENT = { what: 'Insider', reason: 'Quelle hat nicht geantwortet' }
const NONE = { what: 'Insider', reason: 'Keine Insider-Meldungen dieser Firma bei der SEC gefunden' }
const TOO_MANY = { what: 'Insider', reason: 'Zu viele Insider-Meldungen für eine vollständige Auswertung' }
const people = (r: Awaited<ReturnType<typeof secInsider>>) => {
  assert.ok(!isGap(r), JSON.stringify(r))
  return [r.buyers, r.sellers]
}

test('only filings of the 90 days before the cut-off count', async () => {
  const s = setup([{ filed: ago(0) }, { filed: ago(1), side: 'P' }, { filed: ago(89) }, { filed: ago(90) }, { filed: ago(91) }])
  const r = await s.run()
  assert.deepEqual(r, { buyers: 1, sellers: 1, planOnly: 0, bought: 20, sold: 20, lastBuy: ago(1), lastSell: ago(89), program: false, planBuys: false, holders: false, foreign: false })
  assert.equal(s.loaded(), 2)
  // No name reaches the cache, and no company figures are loaded.
  assert.ok(![...s.store.values()].some((v) => v.body.includes('Muster')))
  assert.ok(!s.asked.some((u) => u.includes('companyfacts')))
})

test('a trade reported late is never named as the latest one: a later one may stand in a filing before the window', async () => {
  const s = setup([{ filed: ago(5), side: 'P', day: ago(400) }, { filed: ago(95), side: 'P', day: ago(97) }, { filed: ago(3), day: ago(4) }])
  const r = await s.run()
  assert.ok(!isGap(r))
  assert.deepEqual([r.buyers, r.lastBuy, r.lastSell], [1, null, ago(4)])
  const edge = await setup([{ filed: ago(5), day: ago(90) }, { filed: ago(5), side: 'P', day: ago(89) }]).run()
  assert.ok(!isGap(edge))
  assert.deepEqual([edge.lastBuy, edge.lastSell], [ago(89), null])
})

test('the days are those of New York, also after midnight UTC', async () => {
  // 02:00Z is still the 14th in New York, and the window starts after 15 September.
  const s = setup([{ filed: '2026-12-14' }, { filed: '2026-12-13' }, { filed: '2026-09-16', side: 'P' }, { filed: '2026-09-15', side: 'P' }])
  assert.deepEqual(people(await s.run(Date.parse('2026-12-15T02:00:00Z') / 1000)), [1, 1])
})

test('a filing of the cut-off day does not change a replay', async () => {
  const s = setup([{ filed: ago(1), form: '4/A', amends: ago(5) }, { filed: ago(1) }, { filed: ago(5), side: 'P' }])
  assert.deepEqual(people(await s.run()), [1, 2])
  assert.deepEqual(people(await s.run(asOf - DAY)), [1, 0])
})

test('a late correction of an old filing does not count, but proves that the firm reports', async () => {
  for (const amends of [ago(100), ago(90)]) {
    const s = setup([{ filed: ago(5), form: '4/A', amends }])
    assert.deepEqual(people(await s.run()), [0, 0])
  }
  const inside = setup([{ filed: ago(5), form: '4/A', amends: ago(89) }])
  assert.deepEqual(people(await inside.run()), [0, 1])
})

test('filings about other firms are not counted', async () => {
  const s = setup([...Array.from({ length: 4 }, () => ({ filed: ago(3), issuer: 222 })), ...Array.from({ length: 3 }, () => ({ filed: ago(4) }))])
  assert.deepEqual(people(await s.run()), [0, 3])
})

test('one filing in the lists of two firms: the cached answer of the one is not read for the other', async () => {
  const s = setup([{ filed: ago(3), issuer: 222, side: 'P' }, { filed: ago(4) }])
  assert.deepEqual(people(await s.run()), [0, 1])
  assert.deepEqual(people(await s.run(asOf, 'BBB')), [1, 0])
  assert.deepEqual(people(await s.run()), [0, 1])
})

test('a firm that only files about others is a gap, a quiet firm is zero', async () => {
  assert.deepEqual(await setup([{ filed: ago(5), issuer: 222 }, { filed: ago(200), issuer: 222 }]).run(), NONE)
  assert.deepEqual(people(await setup([{ filed: ago(5), issuer: 222 }, { filed: ago(200) }]).run()), [0, 0])
  assert.deepEqual(await setup([]).run(), NONE)
  // Only the five newest of the last year are asked.
  const old = setup([...Array.from({ length: 5 }, () => ({ filed: ago(200), issuer: 222 })), { filed: ago(300) }, { filed: ago(400) }])
  assert.deepEqual(await old.run(), NONE)
  assert.equal(old.loaded(), 5)
})

test('one failing filing gives no partial sum', async () => {
  const s = setup(Array.from({ length: 12 }, () => ({ filed: ago(3) })))
  s.broken.add(s.filings[11].nr)
  assert.deepEqual(await s.run(), SILENT)
  const before = s.loaded()
  s.broken.clear()
  assert.deepEqual(people(await s.run()), [0, 12])
  assert.equal(s.loaded() - before, 1)
})

test('the first failure ends the search after its group', async () => {
  const s = setup(Array.from({ length: 12 }, () => ({ filed: ago(3) })))
  s.broken.add(s.filings[0].nr).add(s.filings[1].nr)
  assert.deepEqual(await s.run(), SILENT)
  assert.equal(s.loaded(), 8)
})

test('after a minute no further group is asked, and the loaded filings stay', async () => {
  const s = setup(Array.from({ length: 20 }, () => ({ filed: ago(3) })), { slow: 7_500 })
  assert.deepEqual(await s.run(), SILENT)
  assert.equal(s.loaded(), 8)
  // The cached group takes no time, so the next run gets through the next one.
  assert.deepEqual(await s.run(), SILENT)
  assert.equal(s.loaded(), 16)
  assert.deepEqual(people(await s.run()), [0, 20])
  assert.equal(s.loaded(), 20)
  const quick = setup(Array.from({ length: 16 }, () => ({ filed: ago(3) })), { slow: 7_000 })
  assert.deepEqual(people(await quick.run()), [0, 16])
  // The minute counts for the whole search: here it ends before the older filings are asked.
  const older = setup([...Array.from({ length: 8 }, () => ({ filed: ago(3), issuer: 222 })), { filed: ago(200) }], { slow: 7_500 })
  assert.deepEqual(await older.run(), SILENT)
  assert.equal(older.loaded(), 8)
})

test('company data first, then insiders from the same cache: the list is asked once', async () => {
  const s = setup([{ filed: ago(3) }, { filed: ago(4), side: 'P' }])
  const c = await companyFor('AAA', s.o, async () => undefined)
  assert.ok(!isGap(c), JSON.stringify(c))
  const r = await s.run()
  assert.deepEqual(people(r), [1, 1])
  assert.ok(!isGap(r) && r.bought === 20 && r.sold === 20)
  assert.equal(s.asked.filter((u) => u === 'https://data.sec.gov/submissions/CIK0000000111.json').length, 1)
})

test('an old cut-off reads the older list', async () => {
  const page = (n: number) => `CIK0000000111-submissions-00${n}`
  const file = (n: number, from: string, to: string) => ({ name: `${page(n)}.json`, filingFrom: from, filingTo: to })
  const at = asOf - 200 * DAY
  const older = numbered([{ filed: ago(210) }, { filed: ago(280) }, { filed: ago(295) }]).map((f, i) => ({ ...f, nr: nrOf(50 + i) }))
  // The main list starts in the middle of a day, and one filing stands in both lists.
  const both = { filed: ago(205), nr: nrOf(60), owner: 60 }
  const s = setup([{ filed: ago(5) }, both], {
    annual: [],
    files: [file(1, ago(204), ago(150)), file(2, ago(300), ago(205)), file(3, ago(400), ago(301))],
    pages: { [page(2)]: [both, ...older] }
  })
  // Page 1 touches the window too, so it is asked; here it is gone.
  assert.deepEqual(await s.run(at), SILENT)

  const one = setup([{ filed: ago(5) }, both], { annual: [], files: [file(2, ago(300), ago(205)), file(3, ago(400), ago(301))], pages: { [page(2)]: [both, ...older] } })
  assert.deepEqual(people(await one.run(at)), [0, 3])
  assert.deepEqual(one.asked.filter((u) => u.includes('-submissions-')), [`https://data.sec.gov/submissions/${page(2)}.json`])
  assert.ok(one.store.has(`subpage-${page(2)}`))
  assert.equal(one.loaded(), 3)

  const four = setup([{ filed: ago(5) }], { annual: [], files: [1, 2, 3, 4].map((n) => file(n, ago(280 - n), ago(280 - n))) })
  assert.deepEqual(await four.run(at), TOO_MANY)
  assert.equal(four.asked.filter((u) => u.includes('-submissions-')).length, 0)

  for (const bad of [{ ...file(2, ago(300), ago(205)), name: '../x.json' }, { ...file(2, ago(300), ago(205)), filingTo: 7 }, null]) {
    const b = setup([{ filed: ago(5) }], { annual: [], files: [bad] })
    assert.deepEqual(await b.run(at), SILENT)
    assert.ok(!b.asked.some((u) => u.includes('x.json')))
  }
  // A young company: no older list, so the main list is all there is.
  assert.deepEqual(people(await setup([{ filed: ago(5) }], { annual: [] }).run()), [0, 1])
})

test('more than 150 filings are a gap without loading them', async () => {
  const s = setup(Array.from({ length: FORM4_MAX + 1 }, () => ({ filed: ago(3) })))
  assert.deepEqual(await s.run(), TOO_MANY)
  assert.equal(s.loaded(), 0)
  assert.deepEqual(people(await setup(Array.from({ length: FORM4_MAX }, () => ({ filed: ago(3) }))).run()), [0, FORM4_MAX])
})

test('sums only for 10-K filers', async () => {
  const sums = async (annual: [string, string][], at = asOf) => {
    const r = await setup([{ filed: ago(3) }, { filed: '2026-06-10' }], { annual }).run(at)
    assert.ok(!isGap(r))
    return [r.sellers, r.bought, r.sold, r.foreign]
  }
  // foreign: the newest annual report known is not a 10-K; none known says nothing.
  assert.deepEqual(await sums([['20-F', '2020-01-01']]), [1, null, null, true])
  assert.deepEqual(await sums([]), [1, null, null, false])
  assert.deepEqual(await sums([['10-K', '2020-01-01']]), [1, 0, 20, false])
  // A report filed after the cut-off does not change a replay.
  const june = Date.parse('2026-06-15T21:00:00Z') / 1000
  assert.deepEqual(await sums([['10-K', '2026-09-01'], ['20-F', '2025-03-03']], june), [1, null, null, true])
  assert.deepEqual(await sums([['20-F', '2026-09-01'], ['10-K', '2025-03-03']], june), [1, 0, 20, false])
  assert.deepEqual(await sums([['10-K', '2026-09-01']], june), [1, null, null, false])
})

test('unusable entries of the list: a filing of the window is never skipped', async () => {
  for (const bad of [{ nr: '../../x' }, { doc: 'form4.txt' }, { doc: 'a/b.xml' }, { filed: '2026-13-01' }]) {
    const s = setup([{ filed: ago(3) }, { filed: ago(4), ...bad }])
    assert.deepEqual(await s.run(), SILENT, JSON.stringify(bad))
  }
  // Other forms and old entries may be junk.
  const junk = setup([{ filed: ago(3) }, { filed: 'kaputt', form: '8-K' }, { filed: ago(100), doc: 'old.txt' }])
  assert.deepEqual(people(await junk.run()), [0, 1])
  for (const list of [{}, { filings: {} }, { filings: { recent: { form: ['4'], filingDate: 'x' } } }])
    assert.deepEqual(await setup([], { lists: { '0000000111': list } }).run(), SILENT)
})

test('a damaged cached filing is loaded again', async () => {
  const s = setup([{ filed: ago(3) }])
  await s.run()
  const key = [...s.store.keys()].find((k) => k.startsWith('f4-'))!
  const good = s.store.get(key)!.body
  const row = JSON.parse(good)
  for (const body of ['{"rows":[', 'null', '{}', JSON.stringify({ ...row, rows: [{ ...row.rows[0], shares: '10' }] }), JSON.stringify({ ...row, rows: [null] }), JSON.stringify({ ...row, rows: [{ ...row.rows[0], day: undefined }] })]) {
    s.store.set(key, { savedAt: asOf * 1000, body })
    const before = s.loaded()
    assert.deepEqual(people(await s.run()), [0, 1], body)
    assert.equal(s.loaded() - before, 1)
    assert.equal(s.store.get(key)!.body, good)
  }
})

test('an unknown symbol is a gap named Insider', async () => {
  assert.deepEqual(await setup([]).run(asOf, 'ZZZZ'), { what: 'Insider', reason: 'Keine SEC-Meldung für dieses Symbol' })
})

// These two move the clock far ahead (it never goes back), so they stay last.
test("a list saved before New York's midnight is asked again: yesterday's filings count from today on", async () => {
  const lists: Record<string, unknown> = {}
  const s = setup([{ filed: '2027-02-20' }, { filed: '2027-03-02' }], { lists })
  const answer = (n: number) => void (lists['0000000111'] = { filings: { recent: arrays(s.filings.slice(0, n), [['10-K', '2020-01-01']]), files: [] } })
  const asks = () => s.asked.filter((u) => u.endsWith('/submissions/CIK0000000111.json')).length
  const runAt = (iso: string) => s.run((clock = Date.parse(iso)) / 1000)
  answer(1)
  // 14:00 in New York; the second sale is filed that evening.
  assert.deepEqual(people(await runAt('2027-03-02T19:00:00Z')), [0, 1])
  answer(2)
  assert.deepEqual(people(await runAt('2027-03-03T18:00:00Z')), [0, 2])
  assert.equal(asks(), 2)
  // Later the same day, and company data right after: no new request.
  assert.deepEqual(people(await runAt('2027-03-03T22:00:00Z')), [0, 2])
  assert.ok(!isGap(await companyFor('AAA', s.o, async () => undefined)))
  assert.equal(asks(), 2)
})

test('an older list from before midnight is asked again, also on the day the clocks change', async () => {
  const name = 'CIK0000000111-submissions-001'
  const s = setup([{ filed: '2027-02-01' }], {
    annual: [],
    files: [{ name: `${name}.json`, filingFrom: '2026-01-01', filingTo: '2026-12-20' }],
    pages: { [name]: [{ filed: '2026-12-20', nr: nrOf(80), owner: 80 }] }
  })
  const asks = () => s.asked.filter((u) => u.includes(name)).length
  const runAt = (iso: string) => s.run((clock = Date.parse(iso)) / 1000)
  // 23:30 in New York, then 13:00 of the next day, which has only twelve hours since midnight (summer time starts).
  assert.deepEqual(people(await runAt('2027-03-14T04:30:00Z')), [0, 2])
  assert.deepEqual(people(await runAt('2027-03-14T17:00:00Z')), [0, 2])
  assert.equal(asks(), 2)
  assert.deepEqual(people(await runAt('2027-03-14T21:00:00Z')), [0, 2])
  assert.equal(asks(), 2)
})

test('a home listing names the SEC firm its ISIN led to; a US ticker needs no such note', async () => {
  const s = setup([{ filed: ago(10) }], { lists: { '0000000111': { name: 'ALPHA AG', filings: { recent: arrays(numbered([{ filed: ago(10) }]), [['10-K', '2020-01-01']]), files: [] } } } })
  s.store.set('isins-SAP.DE', { savedAt: clock, body: '["DE0007164600"]' })
  s.store.set('isin-DE0007164600', { savedAt: clock, body: '{"cik":"0000000111"}' })
  const home = await s.run(asOf, 'SAP.DE')
  assert.ok(!isGap(home), JSON.stringify(home))
  assert.equal(home.firm, 'ALPHA AG')
  const us = await s.run()
  assert.ok(!isGap(us) && !('firm' in us))
})
