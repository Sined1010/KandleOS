import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { Candidate } from '../data/sec/peers.ts'
import type { SecCompany } from '../data/sec/company.ts'
import { isGap, type Daily, type Gap } from '../shared/analysis/asof.ts'
import { peerTable, type PeerSet } from '../shared/analysis/peers.ts'
import { setLang } from '../shared/i18n.ts'
import { normalize, type Fundamentals } from '../shared/sec/normalize.ts'
import { capOf, findPeers, peerPreview, previewPeers, type PeerDeps } from './peerRun.ts'

setLang('de')
const NOW = Date.UTC(2026, 11, 10, 12) // ms
const ASOF = NOW / 1000
const WHAT = 'Ähnliche Firmen'

type Opt = { sic?: number | null; form?: string; filed?: string; currency?: string; name?: string; revenue?: number; end?: string; shares?: number } & Partial<Pick<SecCompany, 'master' | 'receipt'>>
/** One fiscal year to 2025-12-31, filed in February; revenue in dollars, the other figures are shares of it. */
function firm(cik: number, o: Opt = {}): SecCompany {
  const { revenue = 100e9, currency = 'USD', form = '10-K', filed = '2026-02-15', end = '2025-12-31' } = o
  const unit = (val: number, start?: string) => ({ units: { [currency]: [{ ...(start && { start }), end, val, accn: 'a1', form, filed }] } })
  const year = (val: number) => unit(val, new Date(Date.parse(end) - 364 * 86400000).toISOString().slice(0, 10))
  return {
    cik: String(cik).padStart(10, '0'), name: o.name ?? `Firm ${cik} Inc`, sic: o.sic === undefined ? 3571 : o.sic, annualFilings: [],
    master: o.master ?? { exchanges: [], formerNames: [] },
    ...(o.receipt && { receipt: true as const }),
    facts: {
      'us-gaap': {
        Assets: unit(revenue * 2), Revenues: year(revenue), NetIncomeLoss: year(revenue * 0.1), OperatingIncomeLoss: year(revenue * 0.2), StockholdersEquity: unit(revenue),
        CashAndCashEquivalentsAtCarryingValue: unit(revenue * 0.1), LongTermDebtNoncurrent: unit(revenue * 0.3), LongTermDebtCurrent: unit(revenue * 0.05)
      },
      dei: { EntityCommonStockSharesOutstanding: { units: { shares: [{ end: '2026-01-31', val: o.shares ?? 1e9, accn: 'a1', form, filed }] } } }
    }
  }
}
const prices = (symbol: string, lastDaysAgo = 1): Daily => ({
  symbol, currency: 'USD', timeZone: 'America/New_York', source: 'Yahoo',
  candles: Array.from({ length: 300 }, (_, i) => ({ time: ASOF - (lastDaysAgo + 299 - i) * 86400, open: 100, high: 100, low: 100, close: 100 + i / 10, volume: 1 }))
})
const own = (o: Opt = {}): { symbol: string; f: Fundamentals } => {
  const f = normalize(firm(1, { name: 'Own Corp', ...o }), ASOF)
  assert.ok(!isGap(f), JSON.stringify(f))
  return { symbol: 'OWN', f }
}
const gap = (reason: string): Gap => ({ what: WHAT, reason })

/** Candidate S<n> at `x` times 100 billion dollars; every firm behind it is sound unless `firms` says otherwise. */
const cand = (n: number, x: number, sic = 3571): Candidate => ({ cik: String(n).padStart(10, '0'), symbol: 'S' + n, sic, revenue: x * 100e9, end: '2025-12-31' })
const inside = (n: number, from = 10): Candidate[] => Array.from({ length: n }, (_, i) => cand(from + i, 1.01 + i / 100))
const outside = (n: number, from = 50): Candidate[] => Array.from({ length: n }, (_, i) => cand(from + i, 20 + i))
type World = PeerDeps & { asked: string[]; priced: string[] }
function world(pool: Candidate[], firms: Record<string, SecCompany | Gap> = {}, over: Partial<PeerDeps> = {}): World {
  const asked: string[] = []
  const priced: string[] = []
  return {
    asked, priced,
    candidates: async () => pool,
    company: async (s) => {
      asked.push(s)
      const c = pool.find((x) => x.symbol === s)
      return firms[s] ?? (c ? firm(+c.cik, { revenue: c.revenue, sic: c.sic }) : { what: 'Firmendaten', reason: 'Keine SEC-Meldung für dieses Symbol' })
    },
    daily: async (s) => (priced.push(s), prices(s)),
    fx: async () => assert.fail('no conversion expected'),
    splitFactor: async () => 1,
    cancelled: () => false,
    ...over
  }
}
const LIVE = { prices: true, replay: false }
const setOf = (r: PeerSet | Gap): PeerSet => (assert.ok(!isGap(r), JSON.stringify(r)), r)
const names = (r: PeerSet | Gap) => setOf(r).peers.map((p) => p.symbol)
const reasonOf = (r: PeerSet | Gap, symbol: string) => setOf(r).dropped.find((d) => d.symbol === symbol)?.reason

test('takes ten inside the span, the closest first, with their figures', async () => {
  const w = world([...inside(12)].reverse())
  const r = setOf(await findPeers(own(), ASOF, w, LIVE))
  assert.deepEqual(names(r), inside(10).map((c) => c.symbol))
  assert.deepEqual([r.level, r.edited, r.dropped], [4, false, []])
  const [p] = r.peers
  assert.equal(p.currency, 'USD')
  assert.equal(p.name, 'Firm 10 Inc')
  assert.ok(Math.abs(p.ratio! - 1.01) < 1e-9)
  assert.equal(p.substitute, false)
  // 129.9 x 1 billion shares over 10.1 billion of profit.
  assert.ok(typeof p.figures.pe === 'number' && Math.abs(p.figures.pe - 129.9 / 10.1) < 1e-9, String(p.figures.pe))
  assert.ok(typeof p.figures.margin === 'number' && Math.abs(p.figures.margin - 20) < 1e-9)
})

test('fills up to five from outside the span, and only to five', async () => {
  const r = await findPeers(own(), ASOF, world([...inside(4), ...outside(6)]), LIVE)
  assert.deepEqual(names(r), ['S10', 'S11', 'S12', 'S13', 'S50'])
  // Enough inside: the first one outside ends the search, without being asked.
  const w = world([...inside(8), ...outside(6)])
  assert.equal(names(await findPeers(own(), ASOF, w, LIVE)).length, 8)
  assert.equal(w.asked.length, 8)
})

test('stops after 24 tries', async () => {
  const w = world(inside(30), Object.fromEntries(inside(30).map((c) => [c.symbol, firm(+c.cik, { form: '20-F' })])))
  assert.deepEqual(await findPeers(own(), ASOF, w, LIVE), gap('Zu wenige ähnliche Firmen (häufigster Grund: ADR)'))
  assert.equal(w.asked.length, 24)
})

test('a group that fell out whole because a source gave nothing ends the search', async () => {
  const no = { what: 'Kurse', reason: 'raw error' }
  const off = { what: 'Firmendaten', reason: 'Quelle hat nicht geantwortet' }
  const refused = { what: 'Firmendaten', reason: 'Die SEC hat die Anfrage abgelehnt (Fehler 403)' }
  const after = (n: number) => (s: string) => +s.slice(1) >= 10 + n
  const outages = (down: (s: string) => boolean): [Partial<PeerDeps>, string][] => {
    const c = async (s: string) => firm(+s.slice(1), { revenue: inside(12).find((x) => x.symbol === s)!.revenue })
    return [
      [{ daily: async (s) => (down(s) ? no : prices(s)) }, 'Keine Kurse am Stichtag'],
      [{ company: async (s) => (down(s) ? off : c(s)) }, off.reason],
      [{ company: async (s) => (down(s) ? refused : c(s)) }, refused.reason],
      [{ company: async (s) => (down(s) ? Promise.reject(new Error('boom')) : c(s)) }, off.reason]
    ]
  }
  /** The symbols the search went on to. */
  const run = async (over: Partial<PeerDeps>, o = {}) => {
    const tried: string[] = []
    const w = world(inside(12), {}, over)
    const { company } = w
    const r = await findPeers(own(), ASOF, { ...w, company: async (s) => (tried.push(s), company(s)) }, { ...LIVE, ...o })
    return { r, tried: tried.length }
  }
  for (const [over, reason] of outages(() => true)) {
    const x = await run(over)
    assert.deepEqual([x.r, x.tried], [gap(`Zu wenige ähnliche Firmen (häufigster Grund: ${reason})`), 4])
  }
  // Four ADRs first: the outage ended the search, so it is the reason, also where three of a similar size are wanted.
  const four = Object.fromEntries(inside(4).map((c) => [c.symbol, firm(+c.cik, { form: '20-F' })]))
  const noPrice = { daily: async () => no }
  const why = ' (häufigster Grund: Keine Kurse am Stichtag)'
  assert.deepEqual(await findPeers(own(), ASOF, world(inside(12), four, noPrice), LIVE), gap('Zu wenige ähnliche Firmen' + why))
  assert.deepEqual(await findPeers(own(), ASOF, world([...inside(9), ...outside(3)], four, noPrice), { ...LIVE, needWide: true }), gap('Zu wenige Firmen ähnlicher Größe' + why))
  // What is there already is compared.
  for (const [over] of outages(after(4))) {
    const x = await run(over)
    assert.deepEqual([names(x.r), x.tried], [['S10', 'S11', 'S12', 'S13'], 8])
  }
  // One of the four fell out for another reason, or stayed: the search goes on.
  const down = outages(() => true)[0][0]
  const adr = world(inside(12), { S13: firm(13, { form: '20-F' }), S17: firm(17, { form: '20-F' }) }, down)
  await findPeers(own(), ASOF, adr, LIVE)
  assert.equal(adr.asked.length, 12)
  assert.equal((await run(outages((s) => s !== 'S13' && +s.slice(1) < 14)[0][0])).tried, 12)
  // A list by hand is always tried whole.
  const list = inside(8).map((c) => c.symbol)
  for (const [over] of outages((s) => list.slice(0, 4).includes(s))) {
    const x = await run(over, { manual: list })
    assert.deepEqual([names(x.r), x.tried], [list.slice(4), 8])
  }
})

test('every reason a candidate falls out for', async () => {
  const bad: [string, Partial<Record<string, SecCompany | Gap>>, string, Partial<PeerDeps>?][] = [
    ['no company data', { S10: { what: 'Firmendaten', reason: 'Keine SEC-Meldung für dieses Symbol' } }, 'Keine SEC-Meldung für dieses Symbol'],
    ['no annual figures', { S10: { ...firm(10), facts: {} } }, 'Keine Jahreszahlen bei der SEC'],
    ['old', { S10: firm(10, { filed: '2024-02-15', end: '2023-12-31' }) }, 'Firmendaten zu alt'],
    ['ADR', { S10: firm(10, { form: '20-F' }) }, 'ADR'],
    // Qwest files for its listed bonds only and reports a share count of zero.
    ['no common shares', { S10: firm(10, { shares: 0 }) }, 'keine Stammaktien'],
    ['another industry now', { S10: firm(10, { sic: 3572 }) }, 'andere SEC-Branche'],
    ['no industry now', { S10: firm(10, { sic: null }) }, 'andere SEC-Branche'],
    ['no revenue for the compared year', { S10: firm(10, { end: '2025-09-30' }) }, 'Kein Umsatz für das Vergleichsjahr'],
    ['implausible revenue', { S10: firm(10, { revenue: 203e9 }) }, 'Umsatzangaben widersprechen sich'],
    ['implausible the other way', { S10: firm(10, { revenue: 49e9 }) }, 'Umsatzangaben widersprechen sich'],
    ['no prices', {}, 'Keine Kurse am Stichtag', { daily: async (s) => (s === 'S10' ? { what: 'Kurse', reason: 'HTTP 429 C:\\Users\\x' } : prices(s)) }],
    ['prices throw', {}, 'Keine Kurse am Stichtag', { daily: async (s) => (s === 'S10' ? Promise.reject(new Error('boom')) : prices(s)) }],
    ['no candles', {}, 'Keine Kurse am Stichtag', { daily: async (s) => (s === 'S10' ? { ...prices(s), candles: [] } : prices(s)) }],
    ['last close too old', {}, 'Keine Kurse am Stichtag', { daily: async (s) => prices(s, s === 'S10' ? 11 : 10) }],
    ['company throws', {}, 'Quelle hat nicht geantwortet', { company: async (s) => (s === 'S10' ? Promise.reject(new Error('boom C:\\x')) : firm(+s.slice(1), { revenue: 102e9 })) }]
  ]
  for (const [why, firms, reason, over] of bad) {
    const r = await findPeers(own(), ASOF, world(inside(6), firms as Record<string, SecCompany>, over), LIVE)
    assert.equal(reasonOf(r, 'S10'), reason, why)
    assert.deepEqual(names(r), ['S11', 'S12', 'S13', 'S14', 'S15'], why)
  }
})

test('the three-digit level takes the related industry, the four-digit one does not', async () => {
  const r = setOf(await findPeers(own(), ASOF, world(inside(4).map((c) => ({ ...c, sic: 3572 }))), LIVE))
  assert.equal(r.level, 3)
  assert.equal(r.peers.length, 4)
})

test('a missing market cap alone does not throw a firm out; a derived operating income is marked', async () => {
  const noShares = firm(10)
  delete (noShares.facts as Record<string, unknown>).dei
  const r = setOf(await findPeers(own(), ASOF, world(inside(5), { S10: noShares }), LIVE))
  assert.equal(r.peers[0].figures.pe, null)
  assert.ok(typeof r.peers[0].figures.margin === 'number')
  const c = firm(10) as SecCompany & { facts: Record<string, Record<string, unknown>> }
  const gaap = c.facts['us-gaap']
  // No operating income line: normalize puts it together from the pre-tax income and the interest.
  gaap.IncomeLossFromContinuingOperationsBeforeIncomeTaxesExtraordinaryItemsNoncontrollingInterest = gaap.OperatingIncomeLoss
  gaap.InterestExpense = gaap.NetIncomeLoss
  delete gaap.OperatingIncomeLoss
  const s = setOf(await findPeers(own(), ASOF, world(inside(5), { S10: c }), LIVE))
  assert.ok(typeof s.peers[0].figures.margin === 'number')
  assert.deepEqual(s.peers.map((p) => p.substitute), [true, false, false, false, false])
  // A bank in a list by hand shows no operating income, so nothing stands in for it.
  const bank = setOf(await findPeers(own(), ASOF, world([], { A: { ...c, sic: 6021 }, B: firm(22), C: firm(23) }), { ...LIVE, manual: ['A', 'B', 'C'] }))
  assert.deepEqual([bank.peers[0].figures.evSales, bank.peers[0].substitute], [null, false])
})

test('the next firm moves up when a price is missing', async () => {
  const r = await findPeers(own(), ASOF, world(inside(12), {}, { daily: async (s) => (s === 'S12' ? { what: 'Kurse', reason: 'x' } : prices(s)) }), LIVE)
  assert.deepEqual(names(r), [...inside(11).map((c) => c.symbol)].filter((s) => s !== 'S12'))
})

test('a firm in Danish kroner is compared in dollars; no rate for Taiwan dollars is a gap, never the raw amount', async () => {
  const seen: unknown[][] = []
  const w = world(inside(5), {}, { fx: async (...a) => (seen.push(a), { rate: 0.157, date: '2025-12-31' }), candidates: async (...a) => (seen.push(a), inside(5)) })
  const r = setOf(await findPeers(own({ currency: 'DKK', revenue: 100e9 / 0.157 }), ASOF, w, LIVE))
  assert.deepEqual(seen[0], ['DKK', 'USD', '2025-12-31'])
  assert.ok(Math.abs((seen[1][2] as number) - 100e9) < 1)
  assert.deepEqual(seen[1].slice(0, 2), [3571, 2025])
  assert.ok(Math.abs(r.peers[0].ratio! - 1.01) < 1e-9)
  for (const fx of [async () => ({ what: 'Wechselkurs', reason: 'x' }), async () => { throw new Error('boom') }]) {
    const twd = world(inside(5), {}, { fx, candidates: async () => assert.fail('never asked with a raw amount') })
    assert.deepEqual(await findPeers(own({ currency: 'TWD' }), ASOF, twd, LIVE), gap('Wechselkurs nicht verfügbar'))
  }
})

test('the own revenue: the newest year while the compared one is still open, a gap when missing or zero', async () => {
  const at = async (o: ReturnType<typeof own>, asOf = ASOF) => {
    let revenue: number | null = null
    const r = await findPeers(o, asOf, world(inside(5), {}, { candidates: async (_, __, x) => ((revenue = x), inside(5)) }), { prices: false, replay: false })
    return { revenue, r }
  }
  // In December 2026 the year 2025 counts; a firm whose last year ended before June 2025 has none for it.
  assert.equal((await at(own({ end: '2025-03-31', filed: '2025-08-01', revenue: 80e9 }))).revenue, 80e9)
  assert.deepEqual((await at(own({ revenue: 0 }))).r, gap('Kein Umsatz für das Vergleichsjahr'))
  const none = own()
  delete none.f.annual.revenue
  assert.deepEqual((await at(none)).r, gap('Kein Umsatz für das Vergleichsjahr'))
  assert.deepEqual((await at(own({ sic: null }))).r, gap('Branche nicht bekannt'))
})

test('replay: a revenue filed after the cut-off drops the firm, and a name is only shown when that day is sure', async () => {
  const asOf = Date.UTC(2026, 5, 1) / 1000
  const daily = async (s: string): Promise<Daily> => ({ ...prices(s), candles: prices(s).candles.filter((c) => c.time <= asOf) })
  const renamed = (to: string): SecCompany => firm(12, { master: { exchanges: [], formerNames: [{ name: 'OLD NAME CO', from: '2000-01-01', to }] } })
  const noMaster = firm(13)
  delete noMaster.master
  const w = world(inside(6), { S10: firm(10, { filed: '2026-06-15' }), S12: renamed('2026-09-01'), S13: noMaster, S14: firm(14, { master: { exchanges: [], formerNames: [{ name: 'LATER', from: '2026-07-01', to: '2026-09-01' }] } }) }, { daily })
  const r = setOf(await findPeers(own(), asOf, w, { prices: true, replay: true }))
  assert.ok(!names(r).includes('S10'))
  assert.deepEqual(r.peers.map((p) => p.name), ['Firm 11 Inc', 'OLD NAME CO', 'S13', 'S14', 'Firm 15 Inc'])
})

test('under three firms is a gap; the rating also wants three of a similar size', async () => {
  assert.deepEqual(await findPeers(own(), ASOF, world(inside(2)), LIVE), gap('Zu wenige ähnliche Firmen'))
  const w = world([...inside(2), ...outside(5)])
  assert.equal(names(await findPeers(own(), ASOF, w, LIVE)).length, 5)
  assert.deepEqual(await findPeers(own(), ASOF, w, { ...LIVE, needWide: true }), gap('Zu wenige Firmen ähnlicher Größe'))
  assert.equal(names(await findPeers(own(), ASOF, world([...inside(3), ...outside(5)]), { ...LIVE, needWide: true })).length, 5)
})

test('too few firms because they fell out: the gap names the most frequent reason, never a source\'s text', async () => {
  const down = { daily: async (): Promise<Gap> => ({ what: 'Kurse', reason: 'HTTP 429 C:\\Users\\x' }) }
  // An outage, inside the span and with larger firms behind it.
  const why = ' (häufigster Grund: Keine Kurse am Stichtag)'
  assert.deepEqual(await findPeers(own(), ASOF, world(inside(6), {}, down), LIVE), gap('Zu wenige ähnliche Firmen' + why))
  assert.deepEqual(await findPeers(own(), ASOF, world([...inside(8), ...outside(3)], {}, down), { ...LIVE, needWide: true }), gap('Zu wenige Firmen ähnlicher Größe' + why))
  // The most frequent one, not the first.
  const adr = firm(10, { form: '20-F' })
  assert.deepEqual(await findPeers(own(), ASOF, world(inside(5), { S10: adr }, down), LIVE), gap('Zu wenige ähnliche Firmen' + why))
  // Two of a similar size were never enough: the one that fell out is not the cause.
  assert.deepEqual(await findPeers(own(), ASOF, world([...inside(2), ...outside(5)], { S10: adr }), { ...LIVE, needWide: true }), gap('Zu wenige Firmen ähnlicher Größe'))
})

test('replay: the size of a compared firm is the one known at the cut-off, not the one on today\'s list', async () => {
  const asOf = Date.UTC(2026, 5, 1) / 1000
  const daily = async (s: string): Promise<Daily> => ({ ...prices(s), candles: prices(s).candles.filter((c) => c.time <= asOf) })
  /** `known` in February; the list holds the figure restated in July. */
  const restated = (c: Candidate, known: number): SecCompany => {
    const f = firm(+c.cik, { revenue: known * 100e9 }) as SecCompany & { facts: Record<string, Record<string, { units: { USD: object[] } }>> }
    const rows = f.facts['us-gaap'].Revenues.units.USD
    rows.push({ ...rows[0], val: c.revenue, accn: 'a2', filed: '2026-07-15' })
    return f
  }
  const run = (list: Candidate[], known: Record<string, number>, needWide = false) =>
    findPeers(own(), asOf, world(list, Object.fromEntries(list.filter((c) => known[c.symbol]).map((c) => [c.symbol, restated(c, known[c.symbol])])), { daily }), { prices: true, replay: true, needWide })
  const r = setOf(await run([...inside(2), cand(30, 0.4)], { S30: 0.21 }))
  const ratio = r.peers.find((p) => p.symbol === 'S30')!.ratio!
  assert.ok(Math.abs(ratio - 0.21) < 1e-9, String(ratio))
  assert.ok(peerTable(r).includes('| S30 | deutlich kleiner |'), peerTable(r))
  // Inside the span on the list, outside it at the cut-off: no firm of a similar size, and the other way round.
  assert.deepEqual(await run([...inside(2), cand(30, 0.15)], { S30: 0.08 }, true), gap('Zu wenige Firmen ähnlicher Größe'))
  assert.equal(names(await run([...inside(2), cand(30, 12)], { S30: 9 }, true)).length, 3)
})

test('a source that fails for the candidates is a gap without its error text', async () => {
  const off = { what: WHAT, reason: 'Quelle hat nicht geantwortet' }
  assert.deepEqual(await findPeers(own(), ASOF, world([], {}, { candidates: async () => off }), LIVE), off)
  assert.deepEqual(await findPeers(own(), ASOF, world([], {}, { candidates: async () => { throw new Error('boom C:\\Users\\x') } }), LIVE), off)
})

test('cancel between groups: no further firm is asked', async () => {
  const w = world(inside(12))
  w.cancelled = () => w.asked.length > 0
  await assert.rejects(findPeers(own(), ASOF, w, LIVE), (e: Error) => e.message === 'Analyse abgebrochen')
  assert.equal(w.asked.length, 4)
})

test('a cancel in the last group, or while the candidates load, ends as a cancel and asks for nothing more', async () => {
  const aborted = (e: Error) => e.message === 'Analyse abgebrochen'
  for (const n of [0, 2, 3]) {
    let cancel = false
    let splits = 0
    const w = world(inside(n), {}, { cancelled: () => cancel, splitFactor: async () => (splits++, 1) })
    const { company } = w
    w.company = async (s) => ((cancel = true), company(s))
    if (!n) w.candidates = async () => ((cancel = true), [])
    await assert.rejects(findPeers(own(), ASOF, w, LIVE), aborted, String(n))
    assert.deepEqual([w.priced.length, splits], [0, 0], String(n))
    // Cancelled while the prices load: no splits any more.
    if (!n) continue
    cancel = false
    const late = world(inside(n), {}, { cancelled: () => cancel, splitFactor: async () => (splits++, 1), daily: async (s) => ((cancel = true), prices(s)) })
    await assert.rejects(findPeers(own(), ASOF, late, LIVE), aborted)
    assert.equal(splits, 0)
  }
})

const pause = (ms: number) => new Promise<void>((r) => setTimeout(r, ms))
const timers = () => process.getActiveResourcesInfo().filter((x) => x === 'Timeout').length

test('limitMs ends a hanging source, starts no further group and leaves no timer', async () => {
  const late: string[] = []
  process.on('unhandledRejection', (e) => late.push(String(e)))
  const before = timers()
  let release!: () => void
  const parked = new Promise<void>((r) => (release = r))
  let splits = 0
  let rates = 0
  // One of them reports in kroner: its revenue would need a rate.
  const w = world(inside(12), { S10: firm(10, { currency: 'DKK' }) }, { splitFactor: async () => (splits++, 1), fx: async () => (rates++, { rate: 1, date: '2025-12-31' }) })
  const { company } = w
  // Two answer late, two fail late.
  w.company = async (s) => {
    const c = await company(s)
    await parked
    return +s.slice(1) % 2 ? Promise.reject(new Error('late')) : c
  }
  assert.deepEqual(await findPeers(own(), ASOF, w, { ...LIVE, limitMs: 20 }), gap('Dauert ohne PC zu lange'))
  assert.equal(w.asked.length, 4)
  release()
  await pause(20)
  assert.deepEqual([w.asked.length, w.priced.length, splits, rates], [4, 0, 0, 0])
  // Prices that come late ask for no splits.
  const dear = world(inside(12), {}, { splitFactor: async () => (splits++, 1), daily: async (s) => (await pause(40), prices(s)) })
  assert.deepEqual(await findPeers(own(), ASOF, dear, { ...LIVE, limitMs: 20 }), gap('Dauert ohne PC zu lange'))
  await pause(50)
  assert.deepEqual([dear.asked.length, splits], [4, 0])
  // The list of candidates itself may hang; its answer then starts nothing either.
  let answer!: (c: Candidate[]) => void
  const slow = world(inside(12), {}, { candidates: () => new Promise((r) => (answer = r)) })
  assert.deepEqual(await findPeers(own(), ASOF, slow, { ...LIVE, limitMs: 20 }), gap('Dauert ohne PC zu lange'))
  answer(inside(12))
  await pause(20)
  assert.equal(slow.asked.length, 0)
  // In time: the timer goes with the answer.
  assert.equal(names(await findPeers(own(), ASOF, world(inside(5)), { ...LIVE, limitMs: 60_000 })).length, 5)
  assert.equal(timers(), before)
  assert.deepEqual(late, [])
})

test('at most four firms at once', async () => {
  let [now, most] = [0, 0]
  const w = world(inside(12))
  const { company } = w
  w.company = async (s) => {
    most = Math.max(most, ++now)
    await pause(1)
    return company(s)
  }
  w.daily = async (s) => (now--, prices(s))
  await findPeers(own(), ASOF, w, LIVE)
  assert.equal(most, 4)
})

// ---- A list by hand ----

const MANUAL = { ...LIVE, manual: ['GOOG', 'SAP', 'AAA', 'BBB', 'CCC', 'DDD'] }
const manualWorld = (over: Record<string, SecCompany | Gap> = {}) =>
  world([], { GOOG: firm(7), GOOGL: firm(7), SAP: firm(8, { form: '20-F' }), AAA: firm(21, { sic: 2000, revenue: 1e9 }), BBB: firm(22), CCC: firm(23), DDD: firm(24), ...over }, {
    candidates: async () => assert.fail('a list by hand asks for no candidates'),
    daily: async (s) => (s === 'BBB' ? { what: 'Kurse', reason: 'raw' } : prices(s))
  })

test('manual list: the own firm, an ADR and a firm without prices are named, the rest counts', async () => {
  const google = { symbol: 'GOOGL', f: normalize(firm(7), ASOF) as Fundamentals }
  const r = setOf(await findPeers(google, ASOF, manualWorld(), MANUAL))
  assert.deepEqual(names(r), ['AAA', 'CCC', 'DDD'])
  assert.deepEqual(r.dropped, [{ symbol: 'GOOG', reason: 'dieselbe Firma' }, { symbol: 'SAP', reason: 'ADR' }, { symbol: 'BBB', reason: 'Keine Kurse am Stichtag' }])
  assert.deepEqual([r.level, r.edited, r.peers.map((p) => p.ratio)], [null, true, [0.01, 1, 1]])
  // Neither the own industry nor the own revenue matters; without the revenue there is no size.
  const bare = own({ sic: null, revenue: 0 })
  const x = setOf(await findPeers(bare, ASOF, manualWorld(), MANUAL))
  assert.deepEqual(x.peers.map((p) => p.ratio), [null, null, null, null])
  // Nor common shares that do not exist.
  assert.equal(reasonOf(await findPeers(own(), ASOF, manualWorld({ DDD: firm(24, { shares: 0 }) }), MANUAL), 'DDD'), 'keine Stammaktien')
})

test('manual list: the size comes from the compared year in dollars as known at the cut-off; a missing one drops nobody', async () => {
  const noRevenue = firm(23)
  delete (noRevenue.facts as Record<string, Record<string, unknown>>)['us-gaap'].Revenues
  const firms = {
    AAA: firm(21, { currency: 'DKK', revenue: 20e9 }), BBB: firm(22, { currency: 'TWD', revenue: 9000e9 }), CCC: noRevenue,
    // Its last year ended before the compared one began: the newest counts, as for the firm itself.
    DDD: firm(24, { end: '2025-03-31', filed: '2025-08-01', revenue: 50e9 })
  }
  const fx: PeerDeps['fx'] = async (from) => (from === 'TWD' ? { what: 'Wechselkurs', reason: 'x' } : { rate: 0.15, date: '2025-12-31' })
  const run = (o: ReturnType<typeof own>, over: Partial<PeerDeps> = {}, at = ASOF) => findPeers(o, at, world([], firms, { fx, ...over }), { ...LIVE, manual: ['AAA', 'BBB', 'CCC', 'DDD'] })
  const ratios = async (r: ReturnType<typeof run>) => setOf(await r).peers.map((p) => p.ratio && Math.round(p.ratio * 1e6) / 1e6)
  const r = run(own())
  assert.deepEqual(await ratios(r), [0.03, null, null, 0.5])
  assert.match(peerTable(setOf(await r)), /\| AAA \| sehr viel kleiner \|[^]*\| BBB \| von Hand gewählt \|[^]*\| DDD \| ähnlich groß \|/)
  assert.deepEqual(await ratios(run(own({ currency: 'DKK', revenue: 1000e9 }))), [0.02, null, null, 0.333333])
  // No rate for the firm itself, or a source that fails: no size, but every firm stays.
  assert.deepEqual(await ratios(run(own({ currency: 'TWD' }))), [null, null, null, null])
  assert.deepEqual(await ratios(run(own(), { fx: async () => { throw new Error('boom') } })), [null, null, null, 0.5])
})

test('manual list: a second share class of a firm in it is the same firm; two left are too few', async () => {
  const r = await findPeers(own(), ASOF, manualWorld(), { ...LIVE, manual: ['GOOG', 'GOOGL', 'AAA', 'CCC'] })
  assert.deepEqual([names(r), reasonOf(r, 'GOOGL')], [['GOOG', 'AAA', 'CCC'], 'dieselbe Firma'])
  assert.deepEqual(await findPeers(own(), ASOF, manualWorld(), { ...LIVE, manual: ['GOOG', 'GOOGL', 'SAP', 'AAA', 'BBB'] }),
    gap('Zu wenige ähnliche Firmen (GOOGL: dieselbe Firma, SAP: ADR, BBB: Keine Kurse am Stichtag)'))
})

// ---- The preview ----

test('previewPeers: the list without asking for prices', async () => {
  const w = world([...inside(6)], { MSFT: firm(1) })
  const r = setOf(await previewPeers('MSFT', null, { ...w, now: () => NOW }))
  assert.equal(r.peers.length, 6)
  assert.deepEqual(w.priced, [])
  assert.ok(r.peers.every((p) => Object.values(p.figures).every((x) => x === null)))
})

test('previewPeers: a coin, an unknown firm, old figures and a missing industry are gaps', async () => {
  const at = (symbol: string, firms: Record<string, SecCompany | Gap> = {}, over: Partial<PeerDeps> = {}) => previewPeers(symbol, null, { ...world(inside(6), firms, over), now: () => NOW })
  const coin = await at('BTCUSDT', {}, { company: async () => assert.fail('a coin asks nothing') })
  assert.ok(isGap(coin) && coin.reason === 'Firmendaten nur für Firmen mit US-Börsenmeldung (SEC)')
  const unknown = await at('XYZ')
  assert.ok(isGap(unknown) && unknown.reason === 'Keine SEC-Meldung für dieses Symbol')
  const thrown = await at('XYZ', {}, { company: async () => { throw new Error('boom') } })
  assert.ok(isGap(thrown) && thrown.reason === 'Quelle hat nicht geantwortet')
  const old = await at('MSFT', { MSFT: firm(1, { filed: '2024-02-15', end: '2023-12-31' }) })
  assert.ok(isGap(old) && old.reason === 'Firmendaten zu alt')
  assert.deepEqual(await at('MSFT', { MSFT: firm(1, { sic: null }) }), gap('Branche nicht bekannt'))
})

test('previewPeers with a cut-off uses the year known then', async () => {
  const seen: unknown[] = []
  const w = world(inside(6), { MSFT: firm(1) }, { candidates: async (_, year) => (seen.push(year), inside(6)) })
  await previewPeers('MSFT', Date.UTC(2026, 2, 1) / 1000, { ...w, now: () => NOW })
  assert.deepEqual(seen, [2024])
})

test('capOf: an ADR has none and asks nothing; a price in pence is converted as pounds', async () => {
  const fail = { splitFactor: async () => assert.fail('asked'), fx: async () => assert.fail('asked') }
  assert.ok(isGap(await capOf(prices('SAP'), own().f, true, ASOF, fail)))
  const seen: unknown[] = []
  const cap = await capOf({ ...prices('HSBA.L'), currency: 'GBp' }, own().f, false, ASOF, { splitFactor: async () => 1, fx: async (...a) => (seen.push(a), { rate: 1.3, date: '2026-12-09' }) })
  assert.deepEqual(seen, [['GBP', 'USD', '2026-12-09']])
  assert.ok(!isGap(cap) && Math.abs(cap.value - 129.9e9 / 100 * 1.3) < 1)
})

test('peerPreview: a second ask for the same value shares the running search; bad input is a gap without a search', async () => {
  const w = world([...inside(6)], { MSFT: firm(1) })
  const [a, b] = [peerPreview('MSFT', null, { ...w, now: () => NOW }), peerPreview('MSFT', null, { ...w, now: () => NOW })]
  assert.equal(a, b)
  const r = await a
  assert.ok(!isGap(r) && r.peers.length === 6 && r.peers.every((p) => typeof p.ratio === 'number'), JSON.stringify(r))
  assert.equal(w.asked.filter((s) => s === 'MSFT').length, 1)
  // Settled: the next ask searches again.
  assert.notEqual(peerPreview('MSFT', null, { ...w, now: () => NOW }), a)
  for (const bad of ['BTCUSDT', 'a b', 7, null]) assert.ok(isGap(await peerPreview(bad, null, { ...w, now: () => NOW })), String(bad))
})
