import { test, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import { setHttp, fetchHttp } from '../http.ts'
import { isGap } from '../../shared/analysis/asof.ts'
import type { SecOpts } from './client.ts'
import { secReasons, secRisks } from './filing.ts'

import { setLang } from '../../shared/i18n.ts'
setLang('de')
afterEach(() => setHttp(fetchHttp))

const asOf = Date.parse('2026-12-15T21:00:00Z') / 1000
const TICKERS = { 0: { cik_str: 111, ticker: 'AAA', title: 'ALPHA' } }

// ~2 000 characters of plain risk text, as in filingText.test.ts
const body = (k: number) => `<div>Risk text ${k}. ${'Our results could be harmed by events outside our control, including shifts in demand and competition. '.repeat(10)}</div>
<div>${'These events could also affect our suppliers, partners and customers in ways that are hard to predict. '.repeat(10)}</div>`
const bold = (s: string) => `<div><span style="font-weight:700">${s}</span></div>`
const tenK = (heads: string[]) => `<html><body>${bold('Item 1A. Risk Factors')}
<div>The following risks could materially affect our business.</div>
${heads.map((h, k) => bold(h) + body(k)).join('\n')}
${bold('Item 1B. Unresolved Staff Comments')}<div>None.</div></body></html>`
const heads = (tag: string) => Array.from({ length: 10 }, (_, k) => `The Company may lose market share ${tag} number ${k} to new competitors`)
const GOOD = (tag: string) => tenK(heads(tag))
// Upper-case group heads: the check fails (Pfizer).
const BAD = tenK(['MANAGED CARE TRENDS', 'PRICING AND REIMBURSEMENT', 'COMPETITIVE PRODUCTS', 'PATENT PROTECTION RISKS', 'REGULATORY MATTERS TODAY',
  'GLOBAL OPERATIONS RISKS', 'RESEARCH AND DEVELOPMENT', 'PRODUCT MANUFACTURING', 'CYBERSECURITY THREATS', 'LEGAL PROCEEDINGS RISKS'])
const REASONS = (tag: string) => [
  `Net sales increased in the third quarter compared to last year, primarily due to higher prices of ${tag} products.`,
  `Gross margin improved compared to last year, driven by lower freight costs across all ${tag} segments.`,
  `Operating income increased compared to the prior year, primarily due to higher net sales in all ${tag} regions.`
]
const tenQ = (sentences: string[]) => `<html><body><div><b>Item 2. Management’s Discussion and Analysis</b></div>
${sentences.map((s) => `<p>${s}</p>`).join('\n')}
<div><b>Item 3. Quantitative and Qualitative Disclosures About Market Risk</b></div></body></html>`

type F = { form: string; filed: string; html?: string; doc?: string; status?: number; accn?: string }
let nextNr = 1
const nr = () => `0000000111-26-${String(nextNr++).padStart(6, '0')}`
const arrays = (l: (F & { accn: string })[]) => ({
  form: l.map((f) => f.form),
  filingDate: l.map((f) => f.filed),
  accessionNumber: l.map((f) => f.accn),
  primaryDocument: l.map((f) => f.doc ?? 'report.htm')
})

let clock = asOf * 1000
function setup(list: F[], over: { files?: unknown; pages?: Record<string, F[]> } = {}) {
  const withNr = (l: F[]) => l.map((f) => ({ ...f, accn: f.accn ?? nr() }))
  const recent = withNr(list)
  const pages = Object.fromEntries(Object.entries(over.pages ?? {}).map(([k, l]) => [k, withNr(l)]))
  const byNr = new Map([...recent, ...Object.values(pages).flat()].map((f) => [f.accn.replace(/-/g, ''), f]))
  const asked: string[] = []
  const answer = (status: number, text: string) => ({ status, ok: status < 300, json: async () => JSON.parse(text), text: async () => text, setCookies: [] })
  setHttp(async (url) => {
    asked.push(url)
    if (url.includes('company_tickers')) return answer(200, JSON.stringify(TICKERS))
    const page = /submissions\/(CIK\d+-submissions-\d+)\.json$/.exec(url)?.[1]
    if (page) return pages[page] ? answer(200, JSON.stringify(arrays(pages[page]))) : answer(404, '')
    if (/submissions\/CIK0000000111\.json$/.test(url)) return answer(200, JSON.stringify({ filings: { recent: arrays(recent), files: over.files ?? [] } }))
    const m = /^https:\/\/www\.sec\.gov\/Archives\/edgar\/data\/111\/(\d{18})\/report\.htm$/.exec(url)
    const f = m && byNr.get(m[1])
    if (!f || f.status) return answer(f?.status ?? 404, 'secret detail')
    return answer(200, f.html ?? '')
  })
  const store = new Map<string, { savedAt: number; body: string }>()
  const o: SecOpts = {
    cache: { read: async (k) => store.get(k) ?? null, write: async (k, b) => void store.set(k, { savedAt: clock, body: b }) },
    now: () => clock, version: 'dev', sleep: async (ms) => void (clock += ms)
  }
  const docs = () => asked.filter((u) => u.includes('/Archives/'))
  const docOf = (f: { accn: string }) => `https://www.sec.gov/Archives/edgar/data/111/${f.accn.replace(/-/g, '')}/report.htm`
  return {
    risks: (at = asOf) => secRisks('AAA', at, o, async () => undefined),
    reasons: (accn: string, at = asOf) => secReasons('AAA', accn, at, o, async () => undefined),
    asked, docs, docOf, store, recent, pages, o
  }
}

const WHAT = 'Risiken im Jahresbericht'
const SILENT = { what: WHAT, reason: 'Quelle hat nicht geantwortet' }
const NO_OLD = { what: WHAT, reason: 'Vergleich mit dem Vorjahr nicht möglich' }
const ok = (r: Awaited<ReturnType<typeof secRisks>>) => {
  assert.ok(!isGap(r), JSON.stringify(r))
  return r
}
const filedOf = (r: Awaited<ReturnType<typeof secRisks>>) => {
  const { now, old } = ok(r)
  return [now.filed, isGap(old) ? old : old.filed]
}

test('two plausible annual reports give now and old', async () => {
  const s = setup([{ form: '8-K', filed: '2026-11-01' }, { form: '10-K', filed: '2026-02-10', html: GOOD('now') }, { form: '10-K', filed: '2025-02-12', html: GOOD('old') }])
  const { now, old } = ok(await s.risks())
  assert.deepEqual([now.form, now.filed, now.accn], ['10-K', '2026-02-10', s.recent[1].accn])
  assert.deepEqual(now.items.map((x) => x.head), heads('now'))
  assert.match(now.items[0].body, /Risk text 0\./)
  assert.ok(!isGap(old))
  assert.deepEqual([old.filed, old.accn], ['2025-02-12', s.recent[2].accn])
  assert.deepEqual(old.items.map((x) => x.head), heads('old'))
  assert.equal(s.docs().length, 2)
  // A second run reads the extracts from the cache.
  assert.deepEqual(await s.risks(), { now, old })
  assert.equal(s.docs().length, 2)
  // A 20-F is read with its own rules.
  const twentyF = (tag: string) => GOOD(tag).replace('Item 1A. Risk Factors', 'D. Risk Factors').replace('Item 1B. Unresolved Staff Comments', 'Item 4. Information on the Company')
  const f = setup([{ form: '20-F', filed: '2026-03-10', html: twentyF('now') }, { form: '20-F', filed: '2025-03-12', html: twentyF('old') }])
  assert.deepEqual(filedOf(await f.risks()), ['2026-03-10', '2025-03-12'])
})

const page = (n: number) => `CIK0000000111-submissions-00${n}`
const file = (n: number, from: string, to: string) => ({ name: `${page(n)}.json`, filingFrom: from, filingTo: to })

test('the prior year from one older list', async () => {
  // JPM: the main list reaches back only to June, the prior 10-K lies in the newer of two older lists.
  const s = setup([{ form: '10-K', filed: '2026-02-10', html: GOOD('now') }, { form: '8-K', filed: '2025-06-01' }], {
    files: [file(1, '2024-06-01', '2025-05-31'), file(2, '2023-01-01', '2024-05-31')],
    pages: { [page(1)]: [{ form: '8-K', filed: '2025-05-01' }, { form: '10-K', filed: '2025-02-12', html: GOOD('old') }], [page(2)]: [{ form: '10-K', filed: '2024-02-12', html: GOOD('older') }] }
  })
  assert.deepEqual(filedOf(await s.risks()), ['2026-02-10', '2025-02-12'])
  assert.deepEqual(s.asked.filter((u) => u.includes('-submissions-')), [`https://data.sec.gov/submissions/${page(1)}.json`])
  assert.ok(s.store.has(`subpage-${page(1)}`))
  // A main list that reaches back far enough needs no older list, even without a prior year in it.
  const none = setup([{ form: '10-K', filed: '2026-02-10', html: GOOD('now') }, { form: '8-K', filed: '2024-06-01' }], { files: [file(1, '2023-01-01', '2024-05-31')] })
  assert.deepEqual(filedOf(await none.risks()), ['2026-02-10', NO_OLD])
  assert.ok(!none.asked.some((u) => u.includes('-submissions-')))
  // An unusable older list only costs the comparison.
  for (const bad of [{ ...file(1, '2024-06-01', '2025-05-31'), name: '../x.json' }, { ...file(1, '2024-06-01', '2025-05-31'), filingTo: 7 }, null]) {
    const b = setup([{ form: '10-K', filed: '2026-02-10', html: GOOD('now') }], { files: [bad] })
    assert.deepEqual(filedOf(await b.risks()), ['2026-02-10', NO_OLD])
    assert.ok(!b.asked.some((u) => u.includes('x.json')))
  }
})

test('a report filed on the cut-off day is not read', async () => {
  const s = setup([{ form: '10-K', filed: '2026-12-15', html: GOOD('new') }, { form: '10-K', filed: '2025-12-10', html: GOOD('now') }, { form: '10-K', filed: '2024-12-12', html: GOOD('old') }])
  assert.deepEqual(filedOf(await s.risks()), ['2025-12-10', '2024-12-12'])
  assert.ok(!s.docs().includes(s.docOf(s.recent[0])))
  // The next day it is the newest.
  assert.deepEqual(filedOf(await s.risks(asOf + 86_400)), ['2026-12-15', '2025-12-10'])
})

test("the prior year's older list ends after the cut-off", async () => {
  // A replay before this year's 10-K: the older list overlaps the main one and holds reports filed after the cut-off.
  const at = Date.parse('2026-03-01T21:00:00Z') / 1000
  const s = setup([{ form: '10-K', filed: '2026-03-01', html: GOOD('new') }, { form: '10-K', filed: '2025-02-20', html: GOOD('now') }], {
    files: [file(1, '2023-06-01', '2026-06-01')],
    pages: { [page(1)]: [{ form: '20-F', filed: '2026-04-01', html: GOOD('later') }, { form: '10-K', filed: '2026-03-01', html: GOOD('new') }, { form: '10-K', filed: '2024-02-15', html: GOOD('old') }] }
  })
  const { now, old } = ok(await s.risks(at))
  assert.equal(now.filed, '2025-02-20')
  assert.ok(!isGap(old))
  assert.deepEqual(old.items.map((x) => x.head), heads('old'))
  assert.deepEqual(s.docs(), [s.docOf(s.recent[1]), s.docOf(s.pages[page(1)][2])])
})

test('only the prior year fails → old is a gap', async () => {
  const s = setup([{ form: '10-K', filed: '2026-02-10', html: GOOD('now') }, { form: '10-K', filed: '2025-02-12', html: BAD }])
  const { now, old } = ok(await s.risks())
  assert.deepEqual(now.items.map((x) => x.head), heads('now'))
  assert.deepEqual(old, NO_OLD)
  // No prior year at all, or a report too far back to compare with.
  assert.deepEqual(filedOf(await setup([{ form: '10-K', filed: '2026-02-10', html: GOOD('now') }]).risks()), ['2026-02-10', NO_OLD])
  assert.deepEqual(filedOf(await setup([{ form: '10-K', filed: '2026-02-10', html: GOOD('now') }, { form: '10-K', filed: '2024-11-01', html: GOOD('old') }]).risks()), ['2026-02-10', NO_OLD])
})

test('now fails → whole gap', async () => {
  const s = setup([{ form: '10-K', filed: '2026-02-10', html: BAD }, { form: '10-K', filed: '2025-02-12', html: GOOD('old') }])
  assert.deepEqual(await s.risks(), { what: WHAT, reason: 'Überschriften im Bericht nicht sicher erkennbar' })
  // The prior year is not loaded for nothing.
  assert.equal(s.docs().length, 1)
  assert.deepEqual(await setup([{ form: '8-K', filed: '2026-02-10' }]).risks(), { what: WHAT, reason: 'Kein Jahresbericht bei der SEC' })
  assert.deepEqual(await setup([{ form: '10-K', filed: '2026-02-10', status: 404 }]).risks(), SILENT)
  // An unusable document name or number is never asked for.
  for (const bad of [{ doc: '../x.htm' }, { doc: 'report.pdf' }, { accn: '../../x' }, { accn: '0000000111-26-00001' }]) {
    const b = setup([{ form: '10-K', filed: '2026-02-10', html: GOOD('now'), ...bad }])
    assert.deepEqual(await b.risks(), SILENT, JSON.stringify(bad))
    assert.deepEqual(b.docs(), [], JSON.stringify(bad))
  }
  assert.deepEqual(await setup([{ form: '10-K', filed: 'kaputt', html: GOOD('now') }]).risks(), SILENT)
  assert.deepEqual(await secRisks('ZZZZ', asOf, setup([]).o, async () => undefined), { what: WHAT, reason: 'Keine SEC-Meldung für dieses Symbol' })
})

test('a 404 of the prior report → old is a gap', async () => {
  const s = setup([{ form: '10-K', filed: '2026-02-10', html: GOOD('now') }, { form: '10-K', filed: '2025-02-12', status: 404 }])
  assert.deepEqual(filedOf(await s.risks()), ['2026-02-10', NO_OLD])
  const slow = setup([{ form: '10-K', filed: '2026-02-10', html: GOOD('now') }, { form: '10-K', filed: '2025-02-12', status: 500 }])
  assert.deepEqual(filedOf(await slow.risks()), ['2026-02-10', NO_OLD])
})

test('the cache holds extracts only', async () => {
  const s = setup([{ form: '10-K', filed: '2026-02-10', html: GOOD('now') }, { form: '10-K', filed: '2025-02-12', html: BAD }, { form: '10-Q', filed: '2026-11-01', html: tenQ(REASONS('q')) }])
  await s.risks()
  await s.reasons(s.recent[2].accn)
  const kept = [...s.store].filter(([k]) => /^(risks2|mda2)-/.test(k))
  assert.deepEqual(kept.map(([k]) => k).sort(), [`mda2-${s.recent[2].accn}`, `risks2-${s.recent[0].accn}`, `risks2-${s.recent[1].accn}`])
  for (const [k, v] of kept) {
    assert.ok(!v.body.includes('<'), k)
    assert.ok(v.body.length < (k.startsWith('mda') ? tenQ(REASONS('q')) : BAD).length, k)
  }
  // An unusable list keeps no items.
  assert.deepEqual(JSON.parse(s.store.get(`risks2-${s.recent[1].accn}`)!.body), { ok: false, items: [] })
})

test('a damaged cache entry is fetched again', async () => {
  const s = setup([{ form: '10-K', filed: '2026-02-10', html: GOOD('now') }])
  const first = await s.risks()
  const key = `risks2-${s.recent[0].accn}`
  const good = s.store.get(key)!.body
  const v = JSON.parse(good)
  for (const body of ['{"ok":true', 'null', '{}', JSON.stringify({ ...v, ok: 'yes' }), JSON.stringify({ ...v, items: [null] }),
    JSON.stringify({ ...v, items: [{ head: 7, body: 'x' }] }), JSON.stringify({ ...v, items: [{ head: 'x', body: 'y'.repeat(30_001) }] })]) {
    s.store.set(key, { savedAt: clock, body })
    const before = s.docs().length
    assert.deepEqual(await s.risks(), first, body)
    assert.equal(s.docs().length - before, 1)
    assert.equal(s.store.get(key)!.body, good)
  }
  // A year later the extract is loaded again.
  const before = s.docs().length
  clock += 366 * 86_400_000
  await s.risks()
  assert.equal(s.docs().length - before, 1)
})

test('an amendment is never the newest report', async () => {
  const s = setup([{ form: '10-K/A', filed: '2026-06-01', html: GOOD('fix') }, { form: '10-K', filed: '2026-02-10', html: GOOD('now') },
    { form: '20-F/A', filed: '2025-06-01', html: GOOD('fix') }, { form: '10-K', filed: '2025-02-12', html: GOOD('old') }])
  assert.deepEqual(filedOf(await s.risks()), ['2026-02-10', '2025-02-12'])
  assert.equal(s.docs().length, 2)
})

test("reasons only from the quarter's report", async () => {
  const s = setup([{ form: '10-Q', filed: '2026-11-01', html: tenQ(REASONS('late')) }, { form: '10-Q', filed: '2026-08-01', html: tenQ(REASONS('q')) },
    { form: '10-Q/A', filed: '2026-09-01', html: tenQ(REASONS('fix')) }, { form: '8-K', filed: '2026-07-01', html: tenQ(REASONS('other')) },
    { form: '10-Q', filed: '2026-12-15', html: tenQ(REASONS('cut')) }, { form: '10-Q', filed: '2026-05-01', html: tenQ(REASONS('q').slice(0, 2)) },
    { form: '10-K', filed: '2026-02-10', html: tenQ(REASONS('year')) }])
  const NOT_FOUND = { what: 'Begründungen aus dem Lagebericht', reason: 'im Bericht nicht gefunden' }
  assert.deepEqual(await s.reasons(s.recent[1].accn), REASONS('q'))
  assert.deepEqual(s.docs(), [s.docOf(s.recent[1])])
  assert.deepEqual(await s.reasons(s.recent[6].accn), REASONS('year'))
  // An amendment, another form, a report of the cut-off day, an unknown number, fewer than three sentences, no section.
  for (const accn of [s.recent[2].accn, s.recent[3].accn, s.recent[4].accn, '0000000999-26-000001', s.recent[5].accn]) assert.deepEqual(await s.reasons(accn), NOT_FOUND, accn)
  const none = setup([{ form: '10-Q', filed: '2026-11-01', html: GOOD('x') }])
  assert.deepEqual(await none.reasons(none.recent[0].accn), NOT_FOUND)
  const bad = setup([{ form: '10-Q', filed: '2026-11-01', html: tenQ(REASONS('q')), accn: '0000000111-26-00001' }])
  assert.deepEqual(await bad.reasons('0000000111-26-00001'), { what: 'Begründungen aus dem Lagebericht', reason: 'Quelle hat nicht geantwortet' })
  assert.deepEqual(bad.docs(), [])
  const gone = setup([{ form: '10-Q', filed: '2026-11-01', status: 404 }])
  assert.deepEqual(await gone.reasons(gone.recent[0].accn), { what: 'Begründungen aus dem Lagebericht', reason: 'Quelle hat nicht geantwortet' })
})

test('a home listing names the SEC firm its ISIN led to', async () => {
  const { o, store } = setup([])
  store.set('isins-SAP.DE', { savedAt: clock, body: '["DE0007164600"]' })
  store.set('isin-DE0007164600', { savedAt: clock, body: '{"cik":"0000000111"}' })
  const html = GOOD('x')
  setHttp(async (url) => {
    const body = url.includes('/submissions/') ? JSON.stringify({ name: 'ALPHA AG', filings: { recent: arrays([{ form: '10-K', filed: '2026-02-01', accn: '0000000111-26-000001' }]), files: [] } }) : html
    return { status: 200, ok: true, json: async () => JSON.parse(body), text: async () => body, setCookies: [] }
  })
  const r = await secRisks('SAP.DE', asOf, o, async () => undefined)
  assert.ok(!isGap(r), JSON.stringify(r))
  assert.equal(r.firm, 'ALPHA AG')
})
