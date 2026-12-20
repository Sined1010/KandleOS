// Company portrait (Kurzporträt): size, margins, payouts and share count of the last five fiscal years from the SEC
// figures, plus the SEC's master data as notes. Years are paired by date (atYear, back), never by array position.
import type { SecMaster } from '../../data/sec/company.ts'
import { locale, msg, t } from '../i18n.ts'
import { atYear, back, isFinance, type Concept, type Fundamentals, type SecValue } from '../sec/normalize.ts'
import { asOfDay } from './asof.ts'
import { names } from './balance.ts'
import { addFact, limitNote, type FactSheet, type Unit } from './facts.ts'
import { cagr } from './implied.ts'

// In words: a figure in a label would be copied without an id.
const WHEN = [msg('letztes Geschäftsjahr'), msg('ein Jahr davor'), msg('zwei Jahre davor'), msg('drei Jahre davor'), msg('vier Jahre davor')]
const SPAN = [msg('ein Jahr'), msg('zwei Jahre'), msg('drei Jahre'), msg('vier Jahre')]

type Part = { c: Concept; x: SecValue }
/** A figure of one year with the reported values it was made from; a string is the reason it cannot be had. */
type Got = { value: number; parts: Part[] }
type Row = Got & { when: string; end: string }

/** Why two years cannot be compared: a value that is reported differently in them; null when they can. */
function unlike(a: Part[], b: Part[]): string | null {
  const differs = a.filter((p) => { const q = b.find((x) => x.c === p.c); return q?.x.mark !== p.x.mark || q.x.meaning !== p.x.meaning }).map((p) => p.c)
  return differs.length ? t('unterschiedliche Angaben in den beiden Jahren: {names}', { names: names(differs) }) : null
}
/** Three digits below one billion, more where the amount would otherwise read as zero. */
export const billionDigits = (v: number): number => (v === 0 ? 3 : Math.abs(v) >= 1 ? 2 : Math.min(6, Math.max(3, 1 - Math.floor(Math.log10(Math.abs(v))))))

/** Says what stands in for a figure; the years are named only when it is not all of those shown. */
export function tellNotes(s: FactSheet, label: string, rows: { when: string; parts: { c: Concept; x: Pick<SecValue, 'mark' | 'meaning' | 'tag'> }[] }[]): void {
  const seen = new Map<string, { p: (typeof rows)[number]['parts'][number]; alone: boolean; when: string[] }>()
  for (const r of rows) for (const p of r.parts) {
    // Revenue has its own line and note; a margin does not repeat it.
    if (p.x.mark === 'exact' || (p.c === 'revenue' && r.parts.length > 1)) continue
    const key = `${p.c}|${p.x.mark}|${p.x.meaning}`
    const hit = seen.get(key) ?? { p, alone: r.parts.length === 1, when: [] }
    hit.when.push(r.when)
    seen.set(key, hit)
  }
  for (const { p, alone, when } of seen.values()) {
    const at = { label: when.length === rows.length ? label : `${label} (${when.join(', ')})`, meaning: t(p.x.meaning ?? p.x.tag) }
    if (p.x.mark === 'composed') s.notes.push(t('{label}: zusammengesetzt: {meaning}', at))
    else limitNote(s, alone ? t('{label}: ersatzweise: {meaning}', at) : t('{label}: {part} ersatzweise: {meaning}', { ...at, part: names([p.c]) }))
  }
}

/** `splitSince`: a share split since the report that holds the dividend per share. `short` (the rating): at most 8 facts. */
export function fillProfile(s: FactSheet, f: Fundamentals, o: { adr: boolean; splitSince: boolean; short?: boolean }): void {
  const y = f.yearEnds.at(-1)
  if (!y) { s.gaps.push({ what: t('Kurzporträt'), reason: t('Keine Jahreszahlen bei der SEC') }); return }
  const short = !!o.short
  const finance = isFinance(f.sic)
  const years = WHEN.flatMap((when, n) => {
    const end = n ? back(f, y, n) : y
    return end ? [{ when: t(when), end }] : []
  })
  if (years.length < WHEN.length) s.notes.push(t('Nicht für alle fünf Geschäftsjahre gibt es Zahlen'))

  const gap = (what: string, reason: string): void => void s.gaps.push({ what, reason })
  const put = (label: string, value: number, unit: Unit, parts: Part[], as: { date?: string; digits?: number; currency?: string } = {}): void => {
    const { form, filed } = parts.map((p) => p.x).reduce((a, b) => (b.filed > a.filed ? b : a))
    addFact(s, { label, value, unit, source: t('SEC ({form} vom {filed})', { form, filed }), date: as.date ?? y, digits: as.digits, currency: as.currency })
  }
  const tell = (label: string, rows: Row[]): void => tellNotes(s, label, rows)

  /** The reported values of one year, or the reason with every missing one named. */
  const take = (end: string, cs: Concept[]): Part[] | string => {
    const parts = cs.flatMap((c) => { const x = atYear(f, c, end); return x ? [{ c, x }] : [] })
    return parts.length === cs.length ? parts : t('Bestandteil fehlt: {names}', { names: names(cs.filter((c) => !parts.some((p) => p.c === c))) })
  }
  const single = (c: Concept) => (end: string): Got | string => {
    const x = atYear(f, c, end)
    return x ? { value: x.value, parts: [{ c, x }] } : t('nicht gemeldet')
  }
  /** Percent of revenue: one value, or the first minus the second. */
  const ofRevenue = (pick: (end: string) => Concept[]) => (end: string): Got | string => {
    if ((atYear(f, 'revenue', end)?.value ?? 1) <= 0) return t('Kein Umsatz')
    const cs = pick(end)
    const parts = take(end, [...new Set<Concept>(['revenue', ...cs])])
    if (typeof parts === 'string') return parts
    const v = (c: Concept): number => parts.find((p) => p.c === c)?.x.value ?? NaN
    return { value: ((v(cs[0]) - (cs[1] ? v(cs[1]) : 0)) / v('revenue')) * 100, parts }
  }
  /** One figure over the years; without the last year the whole figure is a gap, older holes are left out. */
  const rowsOf = (label: string, read: (end: string) => Got | string): Row[] => {
    const last = read(y)
    if (typeof last === 'string') { gap(label, last); return [] }
    return years.flatMap((at) => { const g = read(at.end); return typeof g === 'string' ? [] : [{ ...at, ...g }] })
  }
  const money = (label: string, c: Concept, all = false): void => {
    const rows = rowsOf(label, single(c)).slice(0, all ? undefined : 1)
    for (const r of rows) put(`${t('{label} (Mrd. {currency})', { label, currency: f.currency })}, ${r.when}`, r.value / 1e9, 'ratio', r.parts, { date: r.end, digits: billionDigits(r.value / 1e9) })
    tell(label, rows)
  }
  const margin = (label: string, pick: (end: string) => Concept[], change = true): void => {
    const rows = rowsOf(label, ofRevenue(pick))
    if (!rows.length) return
    const shown = short ? rows.slice(0, 1) : rows
    for (const r of shown) put(`${label}, ${r.when}`, r.value, 'pct', r.parts, { date: r.end })
    if (change) {
      const [a, b] = [rows[0], rows[rows.length - 1]]
      const differs = unlike(a.parts, b.parts)
      const what = t('{label}, Veränderung', { label })
      if (rows.length < 2) gap(what, t('Kein früheres Jahr zum Vergleich'))
      else if (differs) gap(what, differs)
      else put(t('{label}, Veränderung gegenüber dem Stand {when} (Prozentpunkte)', { label, when: b.when }), a.value - b.value, 'ratio', a.parts)
    }
    tell(label, shown)
  }
  const growth = (n: number, label: string): void => {
    const last = take(y, ['revenue'])
    if (typeof last === 'string') return gap(label, last)
    const g = cagr(f, y, n)
    const base = take(back(f, y, n) ?? '', ['revenue'])
    if (g === undefined || typeof base === 'string') return gap(label, last[0].x.value > 0 ? t('Umsatz im Ausgangsjahr fehlt oder ist null') : t('Kein Umsatz'))
    const differs = unlike(last, base)
    if (differs) return gap(label, differs)
    put(label, g, 'pct', last)
  }
  const shareCount = (): void => {
    const label = names(['dilutedShares'])
    // Each link compares two years of one report, so a split cannot look like new shares.
    const links: Row[] = []
    for (let n = 0; n < SPAN.length; n++) {
      const end = n ? back(f, y, n) : y
      const x = end ? atYear(f, 'dilutedShares', end) : null
      if (!end || x?.yoy === undefined) break
      links.push({ value: x.yoy, parts: [{ c: 'dilutedShares', x }], when: t(WHEN[n]), end })
    }
    const what = t('{label}, Veränderung', { label })
    if (!links.length) return gap(what, atYear(f, 'dilutedShares', y) ? t('Kein früheres Jahr zum Vergleich') : t('nicht gemeldet'))
    put(t('{label}, Veränderung über {span}', { label, span: t(SPAN[links.length - 1]) }), (links.reduce((p, l) => p * l.value, 1) - 1) * 100, 'pct', links[0].parts)
    tell(label, links)
  }

  const grossProfit = (end: string): Concept[] => (atYear(f, 'grossProfit', end) ? ['grossProfit'] : ['revenue', 'costOfRevenue'])
  const labels = { gross: t('Rohmarge'), operating: t('Operative Marge'), net: t('Nettomarge'), fcf: t('Marge des freien Cashflows') }
  money(t('Umsatz'), 'revenue', !short)
  if (short) growth(3, t('Umsatzwachstum pro Jahr, 3 Jahre'))
  if (finance) gap([...(short ? [] : [labels.gross]), labels.operating, labels.fcf].join(', '), t('nicht sinnvoll bei Finanzfirmen'))
  else {
    if (!short) margin(labels.gross, grossProfit)
    margin(labels.operating, () => ['operatingIncome'])
  }
  margin(labels.net, () => ['netIncome'], !short || finance)
  if (!finance) margin(labels.fcf, () => ['cfo', 'capex'], !short)
  if (!short) {
    growth(3, t('Umsatzwachstum pro Jahr, 3 Jahre'))
    growth(5, t('Umsatzwachstum pro Jahr, 5 Jahre'))
    const label = t('Dividende je Aktie')
    const dps = single('dividendPerShare')(y)
    if (typeof dps === 'string') gap(label, dps)
    else {
      const { currency } = f
      put(`${label}, ${t(WHEN[0])}`, dps.value, 'price', dps.parts, { currency })
      // The year before comes from the same report: after a split an older report has another scale.
      const prior = dps.parts[0].x.prior
      const date = back(f, y, 1)
      if (prior !== undefined && date) put(`${label}, ${t(WHEN[1])}`, prior, 'price', dps.parts, { currency, date })
      if (o.adr) s.notes.push(t('{label}: gilt je Stammaktie, nicht je gehandeltem Papier (ADR)', { label }))
      if (o.splitSince) s.notes.push(t('Nach dem Bericht gab es einen Aktiensplit; die Dividende je Aktie ist noch ohne ihn.'))
    }
    money(t('Gezahlte Dividenden'), 'dividendsPaid')
    money(t('Aktienrückkäufe'), 'buybacks')
    money(t('Aktienbasierte Vergütung'), 'sbc')
  }
  if (!short || !finance) {
    const label = t('Aktienbasierte Vergütung, Anteil am Umsatz')
    const rows = rowsOf(label, ofRevenue(() => ['sbc'])).slice(0, 1)
    for (const r of rows) put(label, r.value, 'pct', r.parts)
    // Long: the amount above already says what stands in.
    if (short) tell(label, rows)
  }
  shareCount()
}

/** Foreign text as one plain line: no control characters, no `<` or `>`, at most `max` characters. */
export function plainText(x: string, max: number): string {
  const line = [...x.replace(/\p{Cf}/gu, '').replace(/[\s\p{C}<>]+/gu, ' ').trim()]
  return line.length > max ? line.slice(0, max - 1).join('').trimEnd() + '…' : line.join('')
}

const NAME_MAX = 100
// The SEC adds a state at the end ("CHASE MANHATTAN CORP /DE/", "WELLS FARGO & COMPANY/MN"); "M/I HOMES" and "A/S" stay.
const bare = (name: string): string => plainText(name.replace(/\s*[/\\]\s*(?:[A-Za-z]{2,4}[/\\]?)?\s*$/, ''), NAME_MAX)
const letters = (name: string): string => bare(name).toLowerCase().replace(/[^\p{L}\p{N}]/gu, '')
/** Former names that are not just today's name in another spelling (JPM lists its own). */
const otherNames = (name: string, m: SecMaster): SecMaster['formerNames'] => m.formerNames.filter((x) => letters(x.name) && letters(x.name) !== letters(name))

/** The firm's name on a day; null when it had another one that the SEC does not tell. */
export function nameAt(name: string, m: SecMaster, day: string): string | null {
  const others = otherNames(name, m)
  const hit = others.filter((x) => x.from <= day && day <= x.to).reduce<SecMaster['formerNames'][number] | null>((a, b) => (!a || b.from > a.from ? b : a), null)
  if (hit) return bare(hit.name)
  return others.some((x) => x.to > day) ? null : bare(name)
}

/** The note with the firm's name on the day of the sheet; null when that name is not known, as in a replay without master data or when only the company number stands in for it. */
export function nameNote(name: string, m: SecMaster | undefined, asOf: number, replay: boolean): string | null {
  const then = m || !replay ? nameAt(name, m ?? { exchanges: [], formerNames: [] }, asOfDay(asOf, 'America/New_York')) : null
  return then && !/^\d+$/.test(then) ? (replay ? t('Name am Stichtag: {name}', { name: then }) : t('Name laut SEC: {name}', { name: then })) : null
}

/** The SEC's master data as notes. A replay never shows what only today's entry knows: a later name, venue or size. */
export function fillMaster(s: FactSheet, name: string, m: SecMaster | undefined, asOf: number, o: { replay: boolean; short?: boolean }): void {
  if (!m) { if (!o.short) s.gaps.push({ what: t('Stammdaten'), reason: t('Keine Angaben bei der SEC') }); return }
  const day = asOfDay(asOf, 'America/New_York')
  const then = nameAt(name, m, day)
  const note = nameNote(name, m, asOf, o.replay)
  if (note) s.notes.push(note)
  if (m.industry) {
    const industry = plainText(m.industry, NAME_MAX) + (m.office ? ` (${plainText(m.office, NAME_MAX)})` : '')
    s.notes.push(o.replay ? t('Branche laut SEC (heutiger Stand): {industry}', { industry }) : t('Branche laut SEC: {industry}', { industry }))
  }
  if (o.short) return
  if (m.yearEndMonth) {
    const month = new Date(Date.UTC(2000, m.yearEndMonth - 1, 1)).toLocaleDateString(locale(), { month: 'long', timeZone: 'UTC' })
    s.notes.push(o.replay ? t('Das Geschäftsjahr endet im {month} (heutiger Stand)', { month }) : t('Das Geschäftsjahr endet im {month}', { month }))
  }
  if (o.replay) s.gaps.push({ what: t('Börse und Größenklasse'), reason: t('nur der heutige Stand ist bekannt') })
  else {
    if (m.size) s.notes.push(t('Größenklasse laut SEC: {size}', { size: { large: t('groß'), mid: t('mittel'), small: t('klein') }[m.size] }))
    if (m.exchanges.length) s.notes.push(t('Börse laut SEC: {names}', { names: m.exchanges.map((x) => plainText(x, NAME_MAX)).join(', ') }))
  }
  const seen = new Set([letters(then ?? '')])
  const former = otherNames(name, m).filter((x) => x.to <= day && !seen.has(letters(x.name)) && seen.add(letters(x.name)))
  // `from` is never shown: it is partly only the start of the SEC's database.
  for (const x of former.slice(0, 3)) s.notes.push(t('Früherer Name: {name} (bis {to})', { name: bare(x.name), to: x.to }))
}

// A period only ends a sentence when no abbreviation owns it ("Apple Inc. Designs …" is still the same sentence).
const ABBREVIATION = /(?:\b(?:Inc|Corp|Ltd|Co)|U\.S)\.$/

/** The description (Yahoo, foreign text) on the sheet's own field: one plain line, cut after a whole sentence, never in `notes`. */
export function fillAbout(s: FactSheet, text: string, day: string, short: boolean): void {
  const max = short ? 600 : 1200
  const line = plainText(text, Infinity)
  if (!line) { s.gaps.push({ what: t('Firmenbeschreibung'), reason: t('Yahoo hat keinen Text dazu') }); return }
  let out = line
  if (line.length > max) {
    const ends = [...line.matchAll(/\.\s+(?=\p{Lu})/gu)].map((m) => m.index + 1).filter((i) => i <= max && !ABBREVIATION.test(line.slice(0, i)))
    const end = ends.at(-1) ?? line.slice(0, max).replace(/\s+\S*$/, '').length
    out = line.slice(0, end || max).trimEnd() + ' …'
  }
  s.about = { text: out, source: 'Yahoo Finance', date: day }
}
