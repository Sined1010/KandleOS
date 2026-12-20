// Similar companies (Ähnliche Firmen): the order of the candidates, the figures of a firm, its place among the others and
// the facts about it. The sheet shows only the firm's own values and places, never a figure of another firm or a distance.
import type { Candidate } from '../../data/sec/peers.ts'
import { msg, t } from '../i18n.ts'
import { atYear, isFinance, type Concept, type Fundamentals, type SecValue } from '../sec/normalize.ts'
import { asOfDay, isGap, type Daily, type Gap } from './asof.ts'
import { names, netDebtOf, zeroDebt } from './balance.ts'
import { addFact, limitNote, plainMarkdown, type FactSheet } from './facts.ts'
import { priceUnit, type MarketCap } from './marketCap.ts'
import { lastYear } from './methods.ts'
import { plainText } from './profile.ts'

/** `span`, `near`: revenue against the firm's own; `level`: firms in the span the four-digit industry needs; `quarterFrom`: compared firms from which a quarter is named. */
export const PEERS = { span: [0.1, 10], near: [0.25, 4], level: 5, min: 3, fill: 5, max: 10, tries: 24, quarterFrom: 5 } as const

/** Last calendar year from 1 April (New York) on, before that the year before it. */
export function revenueYear(asOf: number): number {
  const [year, month] = asOfDay(asOf, 'America/New_York').split('-').map(Number)
  return year - (month >= 4 ? 1 : 2)
}

/** Revenue of the fiscal year that ends from 30 June of `year` to 29 June of the next one (how the SEC frames count, measured). */
export const revenueIn = (f: Fundamentals, year: number): SecValue | null =>
  f.annual.revenue?.findLast((v) => v.end >= `${year}-06-30` && v.end <= `${year + 1}-06-29`) ?? null

/** `pool`: firms of the same three-digit industry. */
export function orderPeers(own: { cik: string; sic: number; revenue: number }, pool: Candidate[]): { level: 4 | 3; list: Candidate[] } {
  const off = (c: Candidate): number => Math.abs(Math.log(c.revenue / own.revenue))
  // The same revenue to the dollar is one business with two filers (SUN and SUNC); no tolerance: PSX and MPC are within half a percent.
  const ordered = (list: Candidate[]): Candidate[] =>
    list.sort((a, b) => off(a) - off(b)).filter((c, i, all) => all.findIndex((x) => x.revenue === c.revenue && x.end === c.end) === i)
  const others = pool.filter((c) => c.cik !== own.cik && c.revenue !== own.revenue)
  const same = ordered(others.filter((c) => c.sic === own.sic))
  const enough = same.filter((c) => within(c.revenue / own.revenue, PEERS.span)).length >= PEERS.level
  return { level: enough ? 4 : 3, list: enough ? same : ordered(others) }
}
export const within = (x: number, [low, high]: readonly [number, number]): boolean => x >= low && x <= high

export type Metric = 'pe' | 'evSales' | 'evEbit' | 'pb' | 'growth' | 'margin' | 'momentum'
/** A number, 'negative' (loss, negative equity or enterprise value) or null (not available). */
export type Figures = Record<Metric, number | 'negative' | null>

export function figuresOf(f: Fundamentals, cap: MarketCap | Gap, d: Daily): Figures {
  // A bank's cash is its customers' money: no enterprise value and no operating margin.
  const finance = isFinance(f.sic)
  const y = f.yearEnds.at(-1) ?? ''
  const v = (c: Concept): number | null => atYear(f, c, y)?.value ?? null
  const value = isGap(cap) ? null : cap.value
  const debt = netDebtOf(f, y)
  const ev = finance || value === null || debt === null ? null : value + debt
  const multiple = (a: number | null, b: number | null): Figures[Metric] => (a === null || b === null ? null : a <= 0 || b <= 0 ? 'negative' : a / b)
  const positive = (x: number | null | undefined): number | null => (x && x > 0 ? x : null)
  const revenue = positive(v('revenue'))
  const prior = positive(atYear(f, 'revenue', y)?.prior)
  const ebit = v('operatingIncome')
  const { candles, full } = lastYear(d)
  const first = full ? positive(candles[0].close) : null
  return {
    pe: multiple(value, v('netIncome')),
    evSales: multiple(ev, revenue),
    evEbit: multiple(ev, ebit),
    pb: multiple(value, v('equity')),
    growth: revenue && prior ? (revenue / prior - 1) * 100 : null,
    margin: !finance && revenue && ebit !== null ? (ebit / revenue) * 100 : null,
    momentum: first ? (candles[candles.length - 1].close / first - 1) * 100 : null
  }
}

/** Place one has the highest value, equal values share the better place; the quarters count equally far from both ends. */
export function rankOf(own: number, others: number[]): { place: number; of: number; part: 'top' | 'middle' | 'bottom' | null } {
  const place = 1 + others.filter((x) => x > own).length
  const of = others.length + 1
  return { place, of, part: of < PEERS.quarterFrom ? null : place <= of / 4 ? 'top' : of + 1 - place <= of / 4 ? 'bottom' : 'middle' }
}

/** `ratio`: revenue against the firm's own, null when one of them is missing (list by hand only). `currency`: of its prices. */
export type Peer = { symbol: string; name: string; ratio: number | null; figures: Figures; substitute: boolean; currency?: string }
export type PeerSet = { level: 4 | 3 | null; peers: Peer[]; dropped: { symbol: string; reason: string }[]; edited: boolean }

// In words: a figure in a label would be copied without an id. `from`: the reported value that names the source, null = prices only.
export const METRICS: Record<Metric, { label: string; from: Concept | null; cap?: true }> = {
  pe: { label: msg('Kurs-Gewinn-Verhältnis (letztes Geschäftsjahr)'), from: 'netIncome', cap: true },
  evSales: { label: msg('Unternehmenswert zu Umsatz'), from: 'revenue', cap: true },
  evEbit: { label: msg('Unternehmenswert zu Betriebsergebnis'), from: 'operatingIncome', cap: true },
  pb: { label: msg('Kurs-Buchwert-Verhältnis'), from: 'equity', cap: true },
  growth: { label: msg('Umsatzwachstum zum Vorjahr'), from: 'revenue' },
  margin: { label: msg('Operative Marge'), from: 'operatingIncome' },
  momentum: { label: msg('Kursveränderung in einem Jahr'), from: null }
}
const PARTS = { top: msg('oberes Viertel'), middle: msg('mittlere Hälfte'), bottom: msg('unteres Viertel') }
const LEVELS = { 4: msg('gleiche SEC-Branche'), 3: msg('verwandte SEC-Branche') }
const NAME_MAX = 100

/** `short` (the rating): only the places, at most six facts. */
export function fillPeers(s: FactSheet, f: Fundamentals, own: Figures, d: Daily, set: PeerSet, o: { adr: boolean; replay: boolean; short: boolean }): void {
  const y = f.yearEnds.at(-1) ?? ''
  const last = d.candles.at(-1)
  const day = last ? asOfDay(last.time, d.timeZone) : y
  const all: Metric[] = isFinance(f.sic) ? ['pe', 'pb', 'growth', 'momentum'] : ['pe', 'evSales', 'evEbit', 'growth', 'margin', 'momentum']
  const shown = all.filter((m) => !(o.adr && METRICS[m].cap))
  if (o.adr) s.gaps.push({ what: all.filter((m) => METRICS[m].cap).map((m) => t(METRICS[m].label)).join(', '), reason: t('Börsenwert nicht sicher: Verhältnis von gehandeltem Papier zu Aktie unbekannt') })

  let negative = false
  let ev = false
  let move = false
  const facts = s.facts.length
  for (const m of shown) {
    const { from, cap } = METRICS[m]
    const label = t(METRICS[m].label)
    const value = own[m]
    const theirs = set.peers.map((p) => p.figures[m])
    const others = theirs.filter((x) => typeof x === 'number')
    const losses = theirs.filter((x) => x === 'negative').length
    const ranked = { source: t('SEC und Kurse von {source}', { source: d.source }), date: day }
    const gap = (reason: string): void => void s.gaps.push({ what: label, reason })
    if (value === null) gap(t('nicht verfügbar'))
    else if (value === 'negative') gap(t('negativer Wert, kein Vergleich möglich'))
    else if (others.length < PEERS.min) gap(t('zu wenige Vergleichsfirmen mit diesem Wert'))
    else {
      if (m === 'evSales' || m === 'evEbit') ev = true
      if (m === 'momentum') move = true
      if (!o.short) {
        const x = from && atYear(f, from, y)
        // A multiple moves with the price, so its day is the one of the close.
        addFact(s, { label, value, unit: cap ? 'ratio' : 'pct', source: x ? t('SEC ({form} vom {filed})', { form: x.form, filed: x.filed }) : d.source, date: x && !cap ? y : day })
      }
      const { place, of, part } = rankOf(value, others)
      addFact(s, { label: t('{label}, Platz (höchster Wert zuerst)', { label }), value: place, unit: 'count', total: of, part: part ? t(PARTS[part]) : undefined, ...ranked })
    }
    if (losses) {
      negative = true
      if (!o.short) addFact(s, { label: t('{label}: Vergleichsfirmen ohne Wert wegen negativer Zahlen', { label }), value: losses, unit: 'count', ...ranked })
    }
  }

  // All notes speak of the comparison: without a place there is none.
  if (!s.facts.slice(facts).some((x) => x.total !== undefined)) return
  s.notes.push(t('Vergleichsfirmen: {names}', { names: set.peers.map((p) => plainText(p.name, NAME_MAX)).join(', ') }))
  s.notes.push(t('Platz eins hat den höchsten Wert; hoch heißt nicht bei jeder Kennzahl gut.'))
  if (o.short) {
    if (negative) s.notes.push(t('Vergleichsfirmen mit negativen Zahlen zählen bei einzelnen Kennzahlen nicht mit.'))
  } else {
    s.notes.push(t('Die Geschäftsjahre der Firmen enden an verschiedenen Tagen; einzelne Zahlen können bis zu einem Jahr auseinanderliegen.'))
    if (move && d.currency && set.peers.some((p) => p.currency && p.figures.momentum !== null && priceUnit(p.currency).cur !== priceUnit(d.currency).cur)) s.notes.push(t('Kursveränderungen in der jeweiligen Börsenwährung, ohne Umrechnung'))
    const zero = ev && zeroDebt(f, y)
    if (zero) limitNote(s, t('Unternehmenswert: {names} nicht ausgewiesen, als null gerechnet', { names: names([zero]) }))
    if (set.level) s.notes.push(t('Auswahl: {level}', { level: t(LEVELS[set.level]) }))
    if (shown.includes('margin') && set.peers.some((p) => p.substitute)) limitNote(s, t('Bei einzelnen Firmen steht für das operative Ergebnis ersatzweise ein anderer Wert.'))
  }
  if (o.replay) s.notes.push(t('Auswahl und Branchen nach heutigem Stand; seitdem verschwundene Firmen fehlen im Vergleich.'))
  if (set.edited && !o.short) s.notes.push(t('Vergleichsliste von Hand geändert'))
}

export function sizeOf(ratio: number | null): string {
  if (ratio === null) return t('von Hand gewählt')
  if (within(ratio, PEERS.near)) return t('ähnlich groß')
  if (within(ratio, PEERS.span)) return ratio < 1 ? t('deutlich kleiner') : t('deutlich größer')
  return ratio < 1 ? t('sehr viel kleiner') : t('sehr viel größer')
}

/** The report's list of the compared firms, made by code (after the number check). */
export function peerTable(set: PeerSet): string {
  const safe = (x: string): string => plainMarkdown(plainText(x, NAME_MAX))
  const notes = [
    ...(set.level ? [t(LEVELS[set.level])] : []),
    ...(set.edited ? [t('Vergleichsliste von Hand geändert')] : []),
    ...set.dropped.map((x) => t('Nicht verwendet: {symbol} ({reason})', { symbol: safe(x.symbol), reason: safe(x.reason) }))
  ]
  return [
    `### ${t('Vergleichsfirmen')}`,
    ...(set.peers.length ? ['', `| ${t('Firma')} | ${t('Symbol')} | ${t('Größe')} |`, '| --- | --- | --- |', ...set.peers.map((p) => `| ${safe(p.name)} | ${safe(p.symbol)} | ${sizeOf(p.ratio)} |`)] : []),
    ...(notes.length ? ['', ...notes.map((n) => '- ' + n)] : [])
  ].join('\n')
}
