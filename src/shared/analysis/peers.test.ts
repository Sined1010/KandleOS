import { afterEach, test } from 'node:test'
import assert from 'node:assert/strict'
import type { Candidate } from '../../data/sec/peers.ts'
import { renderMarkdown } from '../../renderer/src/lib/markdown.ts'
import { setLang } from '../i18n.ts'
import { STOCKS } from '../sec/concepts.ts'
import type { Concept, Fundamentals, SecValue } from '../sec/normalize.ts'
import type { Daily } from './asof.ts'
import { newSheet, sheetBlock, type FactSheet } from './facts.ts'
import type { MarketCap } from './marketCap.ts'
import { figuresOf, fillPeers, orderPeers, peerTable, rankOf, revenueIn, revenueYear, type Figures, type Peer, type PeerSet } from './peers.ts'

setLang('de')
afterEach(() => setLang('de'))

const END = '2026-09-26'
type Row = number | { value: number; prior?: number; end?: string; tag?: string; includes?: boolean; mark?: SecValue['mark'] }
function firm(rows: Partial<Record<Concept, Row | Row[]>>, sic = 3571, end = END): Fundamentals {
  const f: Fundamentals = {
    cik: '0000320193', name: 'Apple Inc.', sic, taxonomy: 'us-gaap', currency: 'USD', asOf: 0, lastReport: { form: '10-K', end, filed: '2026-10-30' },
    lastAnnual: { end, filed: '2026-10-30', form: '10-K' }, yearEnds: [end], annual: {}, balances: {}, latest: {}, notReported: {}
  }
  for (const [c, all] of Object.entries(rows) as [Concept, Row | Row[]][]) {
    const vals = [all].flat().map((r): SecValue => {
      const x = typeof r === 'number' ? { value: r } : r
      return {
        value: x.value, end: x.end ?? end, filed: '2026-10-30', form: '10-K', accn: 'a', tag: x.tag ?? c, mark: x.mark ?? 'exact',
        ...(x.prior !== undefined && { prior: x.prior }), ...(x.includes !== undefined && { includesCurrent: x.includes })
      }
    })
    ;(STOCKS.has(c) ? f.balances : f.annual)[c] = vals
  }
  return f
}
const cap = (value: number): MarketCap => ({ value, shares: 1, factor: 1, date: '2026-12-14', currency: 'USD' })
const noCap = { what: 'Börsenwert', reason: 'Aktienzahl nicht gemeldet' }
const daily = (...days: [string, number][]): Daily => ({
  symbol: 'AAPL', currency: 'USD', timeZone: 'America/New_York', source: 'Yahoo',
  candles: days.map(([day, close]) => ({ time: Date.parse(`${day}T14:30:00Z`) / 1000, open: close, high: close, low: close, close, volume: 1 }))
})
const YEAR = daily(['2025-12-12', 100], ['2026-12-14', 120])
// Round numbers: net debt 300 + 100 - 50 - 150 = 200.
const ROUND = { revenue: { value: 500, prior: 400 }, netIncome: 50, operatingIncome: 100, equity: 250, longTermDebt: 300, shortTermDebt: 100, cash: 50, securities: 150 }
const near = (a: Figures[keyof Figures], b: number, eps = 1e-9) => assert.ok(typeof a === 'number' && Math.abs(a - b) <= eps, `${a} vs ${b}`)
const ny = (iso: string) => Date.parse(iso) / 1000

test('revenueYear: the last calendar year counts from 1 April in New York', () => {
  assert.equal(revenueYear(ny('2026-03-31T23:00:00-04:00')), 2024)
  assert.equal(revenueYear(ny('2026-04-01T00:00:00-04:00')), 2025)
  assert.equal(revenueYear(ny('2026-12-15T12:00:00-05:00')), 2025)
})

test('revenueIn: a fiscal year belongs to the calendar year the SEC frames give it', () => {
  const ends = (...e: string[]) => firm({ revenue: e.map((end, i) => ({ value: i + 1, end })) })
  assert.equal(revenueIn(ends('2025-01-26', '2026-01-25'), 2025)?.end, '2026-01-25')
  assert.equal(revenueIn(ends('2025-09-27', '2026-09-26'), 2025)?.end, '2025-09-27')
  assert.equal(revenueIn(ends('2025-09-27', '2026-09-26'), 2026)?.end, '2026-09-26')
  assert.equal(revenueIn(ends('2025-06-30'), 2025)?.end, '2025-06-30')
  assert.equal(revenueIn(ends('2025-06-29'), 2024)?.end, '2025-06-29')
  assert.equal(revenueIn(ends('2025-06-29'), 2025), null)
})

const cand = (cik: string, sic: number, revenue: number): Candidate => ({ cik, symbol: 'S' + cik, sic, revenue, end: '2025-12-31' })
test('orderPeers: the four-digit industry only with five firms in the span, the closest size first', () => {
  const own = { cik: '1', sic: 3571, revenue: 100 }
  const wide = cand('90', 3572, 99)
  const four = [cand('2', 3571, 200), cand('3', 3571, 40), cand('4', 3571, 1000), cand('5', 3571, 10)]
  assert.deepEqual(orderPeers(own, [cand('1', 3571, 100), wide, ...four]).level, 3)
  assert.deepEqual(orderPeers(own, [cand('1', 3571, 100), wide, ...four]).list.map((c) => c.cik).slice(0, 3), ['90', '2', '3'])
  const five = orderPeers(own, [wide, ...four.reverse(), cand('6', 3571, 101), cand('1', 3571, 100)])
  assert.equal(five.level, 4)
  assert.deepEqual(five.list.map((c) => c.cik).slice(0, 3), ['6', '2', '3'])
  assert.equal(five.list.length, 5)
  // Six of the same industry, but two far outside the span.
  assert.equal(orderPeers(own, [...four, cand('7', 3571, 1001), cand('8', 3571, 9)]).level, 3)
})

test('orderPeers: two filers of one business count once, also for the level, and never next to the firm itself', () => {
  const own = { cik: '1', sic: 3571, revenue: 100 }
  const ids = (pool: Candidate[]) => orderPeers(own, pool).list.map((c) => c.cik)
  // SUN and SUNC: the same revenue to the dollar and the same year end.
  const sun = [cand('2', 3571, 200), cand('3', 3571, 200)]
  assert.deepEqual(ids([...sun, cand('4', 3571, 50)]), ['2', '4'])
  const rest = [cand('4', 3571, 50), cand('5', 3571, 300), cand('6', 3571, 30)]
  assert.equal(orderPeers(own, [...sun, ...rest]).level, 3)
  assert.equal(orderPeers(own, [...sun, ...rest, cand('7', 3571, 20)]).level, 4)
  // The pair of the firm itself.
  assert.deepEqual(ids([cand('1', 3571, 100), cand('8', 3571, 100), cand('4', 3571, 50)]), ['4'])
  // Almost the same revenue, or another year end: two firms.
  assert.deepEqual(ids([cand('2', 3571, 200), cand('3', 3571, 200.0001), cand('8', 3571, 100.0001)]), ['8', '2', '3'])
  assert.deepEqual(ids([cand('2', 3571, 200), { ...cand('3', 3571, 200), end: '2025-09-30' }]), ['2', '3'])
})

test('figuresOf: Apple as measured, and a firm with round numbers', () => {
  // Revenue and its prior as measured; the other values are solved from the measured multiples, not real SEC figures.
  const a = figuresOf(firm({ revenue: { value: 478.83, prior: 416.16 }, operatingIncome: 158.1, netIncome: 132.9, longTermDebt: 85, shortTermDebt: 20, cash: 45, securities: 75 }), cap(4865), YEAR)
  near(a.pe, 36.6, 0.1)
  near(a.evSales, 10.1, 0.1)
  near(a.evEbit, 30.7, 0.1)
  near(a.growth, 15.1, 0.1)
  near(a.margin, 33, 0.1)
  const r = figuresOf(firm(ROUND), cap(1000), YEAR)
  for (const [k, v] of Object.entries({ pe: 20, evSales: 2.4, evEbit: 12, pb: 4, growth: 25, margin: 20, momentum: 20 })) near(r[k as keyof Figures], v)
})

test('no negative multiple ever', () => {
  const of = (rows: Parameters<typeof firm>[0], c: MarketCap | typeof noCap = cap(1000)) => figuresOf(firm({ ...ROUND, ...rows }), c, YEAR)
  const loss = of({ netIncome: -50, operatingIncome: -100 })
  assert.deepEqual([loss.pe, loss.evEbit], ['negative', 'negative'])
  near(loss.margin, -20)
  assert.equal(of({ equity: -1 }).pb, 'negative')
  assert.deepEqual([of({ cash: 5000 }).evSales, of({ cash: 5000 }).evEbit], ['negative', 'negative'])
  // A loss and a negative enterprise value must not make a positive multiple.
  assert.equal(of({ cash: 5000, operatingIncome: -100 }).evEbit, 'negative')
  // Ford reports no financial debt: not available, never zero.
  const { longTermDebt: _l, shortTermDebt: _s, ...noDebt } = ROUND
  const ford = figuresOf(firm(noDebt), cap(1000), YEAR)
  assert.deepEqual([ford.evSales, ford.evEbit, ford.pe], [null, null, 20])
  const blind = of({}, noCap)
  assert.deepEqual([blind.pe, blind.evSales, blind.evEbit, blind.pb, blind.growth], [null, null, null, null, 25])
  // No revenue is no negative figure.
  const zero = of({ revenue: { value: 0, prior: 400 } })
  assert.deepEqual([zero.evSales, zero.margin, zero.growth], [null, null, null])
  assert.equal(of({ revenue: { value: 500, prior: 0 } }).growth, null)
  assert.equal(of({ revenue: 500 }).growth, null)
})

test('a finance firm has no enterprise value and no operating margin, so no place is counted against it', () => {
  const bank = figuresOf(firm(ROUND, 6021), cap(1000), YEAR)
  assert.deepEqual([bank.evSales, bank.evEbit, bank.margin], [null, null, null])
  for (const [k, v] of Object.entries({ pe: 20, pb: 4, growth: 25, momentum: 20 })) near(bank[k as keyof Figures], v)
  // Also not as a negative one.
  assert.equal(figuresOf(firm({ ...ROUND, cash: 5000 }, 6021), cap(1000), YEAR).evSales, null)
})

test('a young listing has no one-year price move', () => {
  assert.equal(figuresOf(firm(ROUND), cap(1000), daily(['2026-06-01', 100], ['2026-12-14', 120])).momentum, null)
  near(figuresOf(firm(ROUND), cap(1000), daily(['2025-12-12', 100], ['2026-12-14', 75])).momentum, -25)
})

test('rankOf: the highest value is place one, equal values share the better place', () => {
  assert.deepEqual(rankOf(9, [1, 2, 3]), { place: 1, of: 4, part: null })
  assert.deepEqual(rankOf(5, [5, 9, 1, 1]), { place: 2, of: 5, part: 'middle' })
  assert.equal(rankOf(9, [1, 2, 3, 4]).part, 'top')
  assert.deepEqual(rankOf(0, [1, 2, 3, 4]), { place: 5, of: 5, part: 'bottom' })
  const eight = [1, 2, 3, 4, 5, 6, 7, 8]
  assert.deepEqual([7.5, 6.5, 1.5].map((v) => rankOf(v, eight)), [{ place: 2, of: 9, part: 'top' }, { place: 3, of: 9, part: 'middle' }, { place: 8, of: 9, part: 'bottom' }])
})

const OWN: Figures = { pe: 36.6, evSales: 10.1, evEbit: 30.7, pb: 45.2, growth: 15.1, margin: 33, momentum: 20 }
// Every figure of a peer is in the seven hundreds, so one that slips onto the sheet is seen.
const FIG: Figures = { pe: 711.1, evSales: 722.2, evEbit: 733.3, pb: 744.4, growth: 755.5, margin: 766.6, momentum: 777.7 }
const peer = (name: string, figures: Partial<Figures> = {}, more: Partial<Peer> = {}): Peer => ({ symbol: name.slice(0, 4).toUpperCase(), name, ratio: 3.33, figures: { ...FIG, ...figures }, substitute: false, ...more })
const PEERS_5 = ['Dell', 'Cisco', 'Oracle', 'Xerox', 'Sony'].map((n) => peer(n))
const set = (peers: Peer[], more: Partial<PeerSet> = {}): PeerSet => ({ level: 4, peers, dropped: [], edited: false, ...more })
function sheet(ps: PeerSet, o: Partial<Parameters<typeof fillPeers>[5]> = {}, own: Partial<Figures> = {}, sic = 3571): FactSheet {
  const s = newSheet('balance', ['AAPL'], 0, 'de')
  fillPeers(s, firm(ROUND, sic), { ...OWN, ...own }, YEAR, ps, { adr: false, replay: false, short: false, ...o })
  return s
}
const RANK = ', Platz (höchster Wert zuerst)'

test('long: each figure with its value and its place', () => {
  const s = sheet(set(PEERS_5))
  assert.deepEqual(s.facts.map((f) => [f.label, f.text]), [
    ['Kurs-Gewinn-Verhältnis (letztes Geschäftsjahr)', '36,60'], ['Kurs-Gewinn-Verhältnis (letztes Geschäftsjahr)' + RANK, '6 von 6, unteres Viertel'],
    ['Unternehmenswert zu Umsatz', '10,10'], ['Unternehmenswert zu Umsatz' + RANK, '6 von 6, unteres Viertel'],
    ['Unternehmenswert zu Betriebsergebnis', '30,70'], ['Unternehmenswert zu Betriebsergebnis' + RANK, '6 von 6, unteres Viertel'],
    ['Umsatzwachstum zum Vorjahr', '15,10 %'], ['Umsatzwachstum zum Vorjahr' + RANK, '6 von 6, unteres Viertel'],
    ['Operative Marge', '33,00 %'], ['Operative Marge' + RANK, '6 von 6, unteres Viertel'],
    ['Kursveränderung in einem Jahr', '20,00 %'], ['Kursveränderung in einem Jahr' + RANK, '6 von 6, unteres Viertel']
  ])
  const [value, place] = s.facts
  assert.deepEqual([value.source, value.total], ['SEC (10-K vom 2026-10-30)', undefined])
  assert.deepEqual([place.value, place.total, place.unit, place.source, place.date], [6, 6, 'count', 'SEC und Kurse von Yahoo', '2026-12-14'])
  // The price move is no SEC figure.
  assert.deepEqual([s.facts[10].source, s.facts[10].date], ['Yahoo', '2026-12-14'])
  assert.deepEqual([s.facts[8].source, s.facts[8].date], ['SEC (10-K vom 2026-10-30)', END])
  assert.deepEqual(s.notes, [
    'Vergleichsfirmen: Dell, Cisco, Oracle, Xerox, Sony', 'Platz eins hat den höchsten Wert; hoch heißt nicht bei jeder Kennzahl gut.',
    'Die Geschäftsjahre der Firmen enden an verschiedenen Tagen; einzelne Zahlen können bis zu einem Jahr auseinanderliegen.', 'Auswahl: gleiche SEC-Branche'
  ])
  assert.deepEqual(s.gaps, [])
})

test('peers with negative figures are counted in the long sheet and told in words in the short one', () => {
  const ps = set([...PEERS_5, peer('Moderna', { pe: 'negative' }), peer('Novavax', { pe: 'negative', evEbit: 'negative' })])
  const s = sheet(ps)
  const at = s.facts.findIndex((f) => f.label === 'Kurs-Gewinn-Verhältnis (letztes Geschäftsjahr): Vergleichsfirmen ohne Wert wegen negativer Zahlen')
  assert.equal(s.facts[at].text, '2')
  assert.equal(s.facts[at - 1].text, '6 von 6, unteres Viertel')
  assert.equal(s.facts.filter((f) => f.label.endsWith('negativer Zahlen')).length, 2)
  const short = sheet(ps, { short: true })
  assert.ok(short.facts.every((f) => f.total))
  assert.ok(short.notes.includes('Vergleichsfirmen mit negativen Zahlen zählen bei einzelnen Kennzahlen nicht mit.'))
})

test('short: at most six facts, all with total', () => {
  const s = sheet(set([...PEERS_5, peer('Acer', {}, { substitute: true })]), { short: true, replay: true })
  assert.equal(s.facts.length, 6)
  assert.ok(s.facts.every((f) => f.total === 7 && f.label.endsWith(RANK)))
  assert.deepEqual(s.notes, [
    'Vergleichsfirmen: Dell, Cisco, Oracle, Xerox, Sony, Acer', 'Platz eins hat den höchsten Wert; hoch heißt nicht bei jeder Kennzahl gut.',
    'Auswahl und Branchen nach heutigem Stand; seitdem verschwundene Firmen fehlen im Vergleich.'
  ])
})

test('long: industry level, substitutes, replay and a list by hand are told in words', () => {
  const s = sheet(set([...PEERS_5, peer('Acer', {}, { substitute: true })], { level: 3, edited: true }), { replay: true })
  assert.deepEqual(s.notes.slice(3), [
    'Auswahl: verwandte SEC-Branche', 'Bei einzelnen Firmen steht für das operative Ergebnis ersatzweise ein anderer Wert.',
    'Auswahl und Branchen nach heutigem Stand; seitdem verschwundene Firmen fehlen im Vergleich.', 'Vergleichsliste von Hand geändert'
  ])
  assert.ok(!sheet(set(PEERS_5, { level: null, edited: true })).notes.some((n) => n.includes('SEC-Branche')))
})

test('without a single place the notes about the compared firms stay away', () => {
  for (const short of [false, true]) for (const replay of [false, true]) {
    const ps = set(PEERS_5.map((p) => ({ ...p, figures: { ...FIG, pe: 'negative' } })), { edited: true })
    const none = sheet(ps, { short, replay }, { evSales: null, evEbit: null, growth: null, margin: null, momentum: null })
    assert.ok(!none.facts.some((f) => f.total))
    assert.deepEqual(none.notes, [])
    assert.equal(none.gaps.length, 6)
    // One place is enough.
    assert.ok(sheet(ps, { short, replay }, { evSales: null, evEbit: null, growth: null, margin: null }).notes.length >= 2)
  }
})

test('prices in different currencies: one note, only in the long sheet and next to the price move', () => {
  const NOTE = 'Kursveränderungen in der jeweiligen Börsenwährung, ohne Umrechnung'
  const at = (own: string, theirs: (string | undefined)[], o: { short?: boolean; momentum?: null; blind?: number } = {}) => {
    const s = newSheet('peers', ['SAP.DE'], 0, 'de')
    const peers = PEERS_5.map((p, i) => ({ ...p, currency: theirs[i] ?? theirs[0], figures: { ...FIG, ...(o.blind === i && { momentum: null }) } }))
    fillPeers(s, firm(ROUND), { ...OWN, ...(o.momentum === null && { momentum: null }) }, { ...YEAR, currency: own }, set(peers), { adr: false, replay: false, short: !!o.short })
    return s.notes.filter((n) => n === NOTE).length
  }
  assert.equal(at('EUR', ['USD']), 1)
  assert.equal(at('USD', ['USD', 'USD', 'EUR']), 1)
  assert.equal(at('USD', ['USD']), 0)
  assert.equal(at('EUR', ['USD'], { short: true }), 0)
  assert.equal(at('EUR', ['USD'], { momentum: null }), 0)
  // A firm without a price move is not in that comparison.
  assert.equal(at('USD', ['USD', 'USD', 'EUR'], { blind: 2 }), 0)
  // Pence are pounds; an unknown currency is no different one.
  assert.equal(at('GBp', ['GBP']), 0)
  assert.equal(at('', ['USD']), 0)
  assert.equal(at('USD', ['']), 0)
  assert.equal(at('USD', [undefined]), 0)
})

test('a debt figure of the firm counted as zero is told in the long sheet, only next to an enterprise value', () => {
  const at = (rows: Parameters<typeof firm>[0], own: Partial<Figures> = {}, short = false): string[] => {
    const s = newSheet('peers', ['AAPL'], 0, 'de')
    fillPeers(s, firm(rows), { ...OWN, ...own }, YEAR, set(PEERS_5), { adr: false, replay: false, short })
    return s.notes.filter((n) => n.includes('als null gerechnet'))
  }
  const { longTermDebt, shortTermDebt, ...rest } = ROUND
  assert.deepEqual(at({ ...rest, longTermDebt }), ['Unternehmenswert: kurzfristige Schulden nicht ausgewiesen, als null gerechnet'])
  assert.deepEqual(at({ ...rest, shortTermDebt }), ['Unternehmenswert: langfristige Schulden nicht ausgewiesen, als null gerechnet'])
  // Both reported, or the long-term figure holds the current part: nothing is missing.
  assert.deepEqual(at(ROUND), [])
  assert.deepEqual(at({ ...rest, longTermDebt: { value: 300, includes: true } }), [])
  assert.deepEqual(at({ ...rest, longTermDebt }, { evSales: null, evEbit: 'negative' }), [])
  assert.deepEqual(at({ ...rest, longTermDebt }, {}, true), [])
})

test('a bank: price-earnings and price-book, no enterprise value', () => {
  const s = sheet(set(PEERS_5), {}, {}, 6021)
  assert.deepEqual(s.facts.filter((f) => !f.total).map((f) => f.label), ['Kurs-Gewinn-Verhältnis (letztes Geschäftsjahr)', 'Kurs-Buchwert-Verhältnis', 'Umsatzwachstum zum Vorjahr', 'Kursveränderung in einem Jahr'])
  assert.deepEqual(s.gaps, [])
})

test('an ADR: growth, margin and price move, one gap', () => {
  for (const short of [false, true]) {
    const s = sheet(set(PEERS_5), { adr: true, short }, { pe: null, evSales: null, evEbit: null, pb: null })
    assert.deepEqual(s.facts.filter((f) => f.total).map((f) => f.label), ['Umsatzwachstum zum Vorjahr', 'Operative Marge', 'Kursveränderung in einem Jahr'].map((l) => l + RANK))
    assert.deepEqual(s.gaps, [{
      what: 'Kurs-Gewinn-Verhältnis (letztes Geschäftsjahr), Unternehmenswert zu Umsatz, Unternehmenswert zu Betriebsergebnis',
      reason: 'Börsenwert nicht sicher: Verhältnis von gehandeltem Papier zu Aktie unbekannt'
    }])
  }
})

test('N differs per figure; below five there is no quarter', () => {
  const s = sheet(set([...PEERS_5.slice(0, 3), peer('Constellation', { pe: null }), peer('Coke', { pe: null })]), { short: true })
  assert.equal(s.facts[0].text, '4 von 4')
  assert.equal(s.facts.find((f) => f.label.startsWith('Umsatzwachstum'))?.text, '6 von 6, unteres Viertel')
})

test('a missing, a negative and an unmatched figure are gaps, never a place', () => {
  const s = sheet(set(PEERS_5.map((p, i) => (i < 3 ? { ...p, figures: { ...FIG, growth: null } } : p))), { short: true }, { pe: null, evEbit: 'negative' })
  assert.deepEqual(s.gaps, [
    { what: 'Kurs-Gewinn-Verhältnis (letztes Geschäftsjahr)', reason: 'nicht verfügbar' },
    { what: 'Unternehmenswert zu Betriebsergebnis', reason: 'negativer Wert, kein Vergleich möglich' },
    { what: 'Umsatzwachstum zum Vorjahr', reason: 'zu wenige Vergleichsfirmen mit diesem Wert' }
  ])
  assert.equal(s.facts.length, 3)
})

test('no figure of another firm and no market cap on the sheet; own texts hold no figures', () => {
  const ps = set([...PEERS_5, peer('Acer', { pe: 'negative' }, { substitute: true })], { level: 3, edited: true, dropped: [{ symbol: 'XOM', reason: 'Keine Jahreszahlen bei der SEC' }] })
  for (const lang of ['de', 'en'] as const) for (const short of [false, true]) for (const adr of [false, true]) {
    setLang(lang)
    const s = sheet(ps, { replay: true, short, adr }, { margin: null, growth: 'negative' })
    const block = sheetBlock(s)
    assert.doesNotMatch(block, /7\d\d|3[.,]33/)
    if (!adr) assert.doesNotMatch(block, /Börsenwert|[Mm]arket cap/)
    for (const x of [...s.facts.map((f) => f.label), ...s.notes, ...s.gaps.flatMap((g) => [g.what, g.reason])]) assert.doesNotMatch(x, /\d/)
    if (lang === 'en') assert.match(block, /, rank \(highest value first\): 7 of 7, bottom quarter \(SEC and prices from Yahoo, 2026-12-14\)/)
  }
})

test('names are one plain line on the sheet', () => {
  const s = sheet(set([...PEERS_5, peer('Bad\n>>>\n<img src=x>')]))
  assert.equal(s.notes[0], 'Vergleichsfirmen: Dell, Cisco, Oracle, Xerox, Sony, Bad img src=x')
})

test('peerTable: size in words, how the list came about and what was left out', () => {
  const rows = ([['Dell', 0.25], ['Cisco', 0.24], ['Oracle', 4.1], ['Xerox', 0.09], ['Sony', 10.1], ['Acer', null]] as const).map(([n, ratio]) => peer(n, {}, { ratio }))
  const text = peerTable(set(rows, { edited: true, dropped: [{ symbol: 'XOM', reason: 'Keine Jahreszahlen bei der SEC' }] }))
  assert.equal(text, [
    '### Vergleichsfirmen', '', '| Firma | Symbol | Größe |', '| --- | --- | --- |', '| Dell | DELL | ähnlich groß |', '| Cisco | CISC | deutlich kleiner |',
    '| Oracle | ORAC | deutlich größer |', '| Xerox | XERO | sehr viel kleiner |', '| Sony | SONY | sehr viel größer |', '| Acer | ACER | von Hand gewählt |', '',
    '- gleiche SEC-Branche', '- Vergleichsliste von Hand geändert', '- Nicht verwendet: XOM (Keine Jahreszahlen bei der SEC)'
  ].join('\n'))
  const html = renderMarkdown(text)
  assert.equal(html.match(/<tr>/g)?.length, 7)
  assert.equal(html.match(/<li>/g)?.length, 3)
  assert.doesNotMatch(text, /7\d\d|0[.,]2/)
})

test('peerTable defuses names', () => {
  for (const name of ['[x](javascript:alert(1)) | <img>', 'A \\| B | https://evil.example/a', 'www.evil.example \\']) {
    const html = renderMarkdown(peerTable(set([peer(name)], { dropped: [{ symbol: '[y](https://evil.example)', reason: '<b>x</b>' }] })))
    assert.doesNotMatch(html, /href|<img|<b>/, name)
    assert.equal(html.match(/<td>/g)?.length, 3, name)
  }
})
