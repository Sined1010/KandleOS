// Balance-sheet check (Bilanz-Check): Piotroski F, Altman Z / Z' / Z'', Beneish M and debt/liquidity ratios as facts.
// Sources: Piotroski (2000) "Value Investing: The Use of Historical Financial Statement Information";
// Altman (1968) Z, Altman (1983) Z' (as given in Altman 2000) and Altman (1995) Z''; Beneish (1999) "The Detection of Earnings Manipulation".
// A year is paired with its predecessor only through atYear (by year end), never by array position.
import { isGap, type Gap } from './asof.ts'
import { addFact, limitNote, type Fact, type FactSheet, type Unit } from './facts.ts'
import type { MarketCap } from './marketCap.ts'
import { msg, t } from '../i18n.ts'
import { atYear, back, isFinance, type Concept, type Fundamentals, type SecValue } from '../sec/normalize.ts'

type Why = { concept: Concept; meaning: string; /** only the tag changed between the years */ differs?: boolean }
/** `missing` names every component that is absent (or, for Beneish, only a substitute with another meaning). */
export type Untestable = { point: string; missing: Concept[] }
/** `of` is the number of points that could be tested (9, or 8 when one component is not reported): never read a score without it. */
export type Score =
  | { value: number; parts: Record<string, number>; subs?: string[]; comps?: string[]; of?: number; untestable?: Untestable[] }
  | { missing: Concept[]; why?: Why[]; /** a reason that is not a component, e.g. no prior year end */ reason?: string }

const NAMES: Record<Concept, string> = {
  revenue: msg('Umsatz'), costOfRevenue: msg('Umsatzkosten'), grossProfit: msg('Rohertrag'), operatingIncome: msg('Betriebsergebnis'),
  netIncome: msg('Nettogewinn'), pretaxIncome: msg('Gewinn vor Steuern'), taxExpense: msg('Steueraufwand'), interestExpense: msg('Zinsaufwand'),
  cfo: msg('Cashflow aus dem laufenden Geschäft'), capex: msg('Investitionen'), da: msg('Abschreibungen'), depreciation: msg('Abschreibung'),
  sga: msg('Verwaltungs- und Vertriebskosten'), receivables: msg('Forderungen'), currentAssets: msg('Umlaufvermögen'),
  currentLiabilities: msg('kurzfristige Verbindlichkeiten'), assets: msg('Bilanzsumme'), liabilities: msg('Verbindlichkeiten'),
  longTermDebt: msg('langfristige Schulden'), shortTermDebt: msg('kurzfristige Schulden'), equity: msg('Eigenkapital'),
  retainedEarnings: msg('Gewinnrücklagen'), cash: msg('Kasse'), securities: msg('Wertpapiere'), ppe: msg('Sachanlagen'),
  shares: msg('Aktienzahl (Börsenwert)'), dilutedShares: msg('Aktienzahl (Durchschnitt)'), dividendsPaid: msg('Dividenden'),
  buybacks: msg('Aktienrückkäufe'), sbc: msg('aktienbasierte Vergütung'), dividendPerShare: msg('Dividende je Aktie'),
  epsDiluted: msg('Gewinn je Aktie (verwässert)')
}
export const names = (cs: Concept[]): string => cs.map((c) => t(NAMES[c])).join(', ')
const POINTS: Record<string, string> = {
  roa: msg('Gesamtkapitalrendite positiv'), cfo: msg('Cashflow positiv'), dRoa: msg('Rendite gestiegen'), accrual: msg('Cashflow über Gewinn'),
  dLeverage: msg('Verschuldung gesunken'), dLiquidity: msg('Liquiditätsgrad gestiegen'), noNewShares: msg('keine neuen Aktien'),
  dMargin: msg('Rohmarge gestiegen'), dTurnover: msg('Umschlag gestiegen')
}

type Reader = {
  get: (c: Concept, end?: string) => number
  opt: (c: Concept, end?: string) => number
  prior: (c: Concept, end?: string) => number
  gp: (end?: string) => number
  miss: Set<Concept>
  /** Substitutes as `sub(concept, meaning)`, so the note can name the part that was replaced. */
  subs: Set<string>
  comps: Set<string>
  why: Why[]
  /** Runs one piece of a score; if a component is missing, its notes are dropped and the missing concepts are returned instead. */
  attempt: <T>(fn: () => T) => { v: T } | { missing: Concept[] }
}

const sub = (c: Concept, meaning: string): string => `${c}\u0000${meaning}`

/** Reads values by year end; NaN plus a note for anything absent. `strict` refuses substitutes (Beneish). */
function reader(f: Fundamentals, strict: boolean, pair: string[] = []): Reader {
  const miss = new Set<Concept>()
  const subs = new Set<string>()
  const comps = new Set<string>()
  const why: Why[] = []
  const take = (c: Concept, end?: string): { v: number; prior?: number } => {
    const x = end ? atYear(f, c, end) : null
    if (!x) { miss.add(c); return { v: NaN } }
    if (x.mark === 'substitute') {
      // Strict: only when the other year of the pair has the same tag, so the index compares like with like.
      const other = strict && end ? atYear(f, c, pair.find((e) => e !== end) ?? '') : null
      if (strict && !(other?.mark === 'substitute' && other.tag === x.tag)) {
        miss.add(c)
        if (!why.some((w) => w.concept === c)) why.push({ concept: c, meaning: x.meaning ?? '', ...(other && { differs: true }) })
        return { v: NaN }
      }
    }
    if (x.mark === 'substitute') subs.add(sub(c, x.meaning ?? x.tag))
    if (x.mark === 'composed') comps.add(x.meaning ?? c)
    return { v: x.value, prior: x.prior }
  }
  const get: Reader['get'] = (c, end) => take(c, end).v
  const prior: Reader['prior'] = (c, end) => {
    const p = take(c, end).prior
    if (p === undefined) { miss.add(c); return NaN }
    return p
  }
  const opt: Reader['opt'] = (c, end) => (end && atYear(f, c, end) ? get(c, end) : 0)
  // Gross profit: the reported figure, otherwise revenue minus cost of revenue.
  const gp: Reader['gp'] = (end) => (end && atYear(f, 'grossProfit', end) ? get('grossProfit', end) : get('revenue', end) - get('costOfRevenue', end))
  const attempt: Reader['attempt'] = (fn) => {
    const keepMiss = new Set(miss)
    const keepSubs = new Set(subs)
    const keepComps = new Set(comps)
    miss.clear()
    const v = fn()
    if (!miss.size) { keepMiss.forEach((c) => miss.add(c)); return { v } }
    const missing = [...miss]
    for (const [now, old] of [[subs, keepSubs], [comps, keepComps]]) {
      now.clear()
      old.forEach((x) => now.add(x))
    }
    miss.clear()
    keepMiss.forEach((c) => miss.add(c))
    return { missing }
  }
  return { get, opt, prior, gp, miss, subs, comps, why, attempt }
}

function finish(r: Reader, value: number, parts: Record<string, number>): Score {
  if (r.miss.size) return { missing: [...r.miss], ...(r.why.length && { why: r.why }) }
  return Number.isFinite(value) ? { value, parts, subs: [...r.subs], comps: [...r.comps] } : { missing: [] }
}

const bit = (b: boolean): number => (b ? 1 : 0)

const UNSURE = msg('ob der kurzfristige Teil enthalten ist, ist unklar')
const CUT = msg('kurzfristiger Teil abgezogen')
// The current debt tags a total that holds the current part already contains (us-gaap LongTermDebt, IFRS Borrowings).
const CURRENT_TAGS = new Set(['DebtCurrent', 'LongTermDebtCurrent', 'CurrentBorrowingsAndCurrentPortionOfNoncurrentBorrowings', 'ShorttermBorrowings', 'CurrentPortionOfLongtermBorrowings'])
/** What of the short-term debt such a total holds already: the current part of long-term debt where it is stated. */
const held = (std: SecValue | null): number => std?.currentPart ?? (std && CURRENT_TAGS.has(std.tag) ? std.value : 0)

/** Long-term debt without its current part. The current part is taken out only where normalize found that LongTermDebt holds it. */
function ltdNoncurrent(f: Fundamentals, r: Reader, end?: string): number {
  const ltd = end ? atYear(f, 'longTermDebt', end) : null
  const std = end ? atYear(f, 'shortTermDebt', end) : null
  const had = !!ltd?.meaning && r.subs.has(sub('longTermDebt', ltd.meaning))
  const v = r.get('longTermDebt', end)
  if (ltd?.tag === 'LongTermDebt' && ltd.includesCurrent === undefined) r.subs.add(sub('longTermDebt', UNSURE))
  if (!(ltd?.includesCurrent === true && held(std) > 0)) return v
  // The figure no longer holds the current part, so its note says what was done (unless another year still uses it as is).
  if (!had && ltd.meaning) r.subs.delete(sub('longTermDebt', ltd.meaning))
  r.subs.add(sub('longTermDebt', CUT))
  return Math.max(0, v - held(std))
}

/** All debt minus cash and securities at a year end; null when neither debt figure is reported, NaN (noted in `r`) without cash. */
function netDebtWith(f: Fundamentals, r: Reader, y: string): number | null {
  const ltd = atYear(f, 'longTermDebt', y)
  const std = atYear(f, 'shortTermDebt', y)
  if (!ltd && !std) return null
  // Only where LongTermDebt or IFRS Borrowings holds the current part would a current debt tag add it a second time.
  if (ltd?.tag === 'LongTermDebt' && ltd.includesCurrent === undefined) r.subs.add(sub('longTermDebt', UNSURE))
  // Not known, LongTermDebt most likely holds it too (307 of 330 cases measured at the SEC): only what is beside that part adds.
  const dup = ltd?.includesCurrent === true ? held(std) : ltd?.tag === 'LongTermDebt' && ltd.includesCurrent === undefined ? (std?.currentPart ?? 0) : 0
  return r.opt('longTermDebt', y) + (dup && dup === std?.value ? 0 : r.opt('shortTermDebt', y) - dup) - r.get('cash', y) - r.opt('securities', y)
}
/** Net debt at a year end, or null when debt or cash is not reported: never zero for a missing figure. */
export function netDebtOf(f: Fundamentals, y: string): number | null {
  const r = reader(f, false)
  const net = netDebtWith(f, r, y)
  return r.miss.size ? null : net
}

/** The one debt figure netDebtOf counts as zero because only the other one is reported. */
export const zeroDebt = (f: Fundamentals, y: string): Concept | null =>
  !atYear(f, 'longTermDebt', y) ? 'longTermDebt' : !atYear(f, 'shortTermDebt', y) && atYear(f, 'longTermDebt', y)?.includesCurrent !== true ? 'shortTermDebt' : null

/** The prior year end about one year back, never the one before by position (a 10-KT or a missing year would pair wrongly). */
const priorYear = (f: Fundamentals, y?: string): { p: string } | Extract<Score, { missing: Concept[] }> => {
  const p = y && back(f, y, 1)
  return p ? { p } : { missing: [], reason: t('Geschäftsjahr vor {date} fehlt', { date: y ?? '' }) }
}

export function piotroski(f: Fundamentals): Score {
  const r = reader(f, false)
  const y = f.yearEnds.at(-1)
  const prev = priorYear(f, y)
  if ('missing' in prev) return prev
  const { p } = prev
  const g = r.get
  const roa = (e?: string): number => g('netIncome', e) / g('assets', e)
  // The prior share count comes from the same 10-K as the current one, so a split between the years cannot fake new shares.
  const points: Record<string, () => number> = {
    roa: () => bit(roa(y) > 0),
    cfo: () => bit(g('cfo', y) > 0),
    dRoa: () => bit(roa(y) > roa(p)),
    accrual: () => bit(g('cfo', y) > g('netIncome', y)),
    dLeverage: () => bit(ltdNoncurrent(f, r, y) / g('assets', y) < ltdNoncurrent(f, r, p) / g('assets', p)),
    dLiquidity: () => bit(g('currentAssets', y) / g('currentLiabilities', y) > g('currentAssets', p) / g('currentLiabilities', p)),
    noNewShares: () => bit(g('dilutedShares', y) <= r.prior('dilutedShares', y)),
    dMargin: () => bit(r.gp(y) / g('revenue', y) > r.gp(p) / g('revenue', p)),
    dTurnover: () => bit(g('revenue', y) / g('assets', y) > g('revenue', p) / g('assets', p))
  }
  const parts: Record<string, number> = {}
  const untestable: Untestable[] = []
  for (const [point, fn] of Object.entries(points)) {
    const res = r.attempt(fn)
    if ('v' in res) parts[point] = res.v
    else untestable.push({ point, missing: res.missing })
  }
  // One point that cannot be tested leaves a score over 8; two or more are no score.
  if (untestable.length > 1) untestable.forEach((u) => u.missing.forEach((c) => r.miss.add(c)))
  const sc = finish(r, Object.values(parts).reduce((a, b) => a + b, 0), parts)
  return 'value' in sc ? { ...sc, of: 9 - untestable.length, ...(untestable.length && { untestable }) } : sc
}

/** Z for manufacturers (SIC 2000-3999, needs the market value), Z' for them with `bookOnly` (ADR rule: book equity), Z'' for everything else (book equity). */
export function altman(f: Fundamentals, cap: MarketCap | Gap, bookOnly = false): Score & { variant?: 'z' | 'z1' | 'z2' } {
  const r = reader(f, false)
  const y = f.yearEnds.at(-1)
  const variant = f.sic !== null && f.sic >= 2000 && f.sic <= 3999 ? (bookOnly ? 'z1' : 'z') : 'z2'
  const ta = r.get('assets', y)
  const wc = (r.get('currentAssets', y) - r.get('currentLiabilities', y)) / ta
  const re = r.get('retainedEarnings', y) / ta
  const ebit = r.get('operatingIncome', y) / ta
  const tl = r.get('liabilities', y)
  let value: number
  if (variant === 'z') {
    const sales = r.get('revenue', y) / ta
    let mve = NaN
    if (isGap(cap)) r.miss.add('shares')
    else {
      mve = cap.value
      if (cap.approx && f.latest.shares?.meaning) r.subs.add(sub('shares', f.latest.shares.meaning))
    }
    value = 1.2 * wc + 1.4 * re + 3.3 * ebit + 0.6 * (mve / tl) + 1.0 * sales
  } else if (variant === 'z1') value = 0.717 * wc + 0.847 * re + 3.107 * ebit + 0.42 * (r.get('equity', y) / tl) + 0.998 * (r.get('revenue', y) / ta)
  else value = 6.56 * wc + 3.26 * re + 6.72 * ebit + 1.05 * (r.get('equity', y) / tl)
  return { ...finish(r, value, {}), variant }
}

export function beneish(f: Fundamentals): Score {
  const y = f.yearEnds.at(-1)
  const prev = priorYear(f, y)
  if ('missing' in prev) return prev
  const { p } = prev
  const r = reader(f, true, [y ?? '', p])
  const g = (c: Concept, e?: string): number => r.get(c, e)
  const sales = (e?: string): number => g('revenue', e)
  const ta = (e?: string): number => g('assets', e)
  const dsri = (g('receivables', y) / sales(y)) / (g('receivables', p) / sales(p))
  const gm = (e?: string): number => r.gp(e) / sales(e)
  const gmi = gm(p) / gm(y)
  const hard = (e?: string): number => 1 - (g('currentAssets', e) + g('ppe', e)) / ta(e)
  const aqi = hard(y) / hard(p)
  const sgi = sales(y) / sales(p)
  // Depreciation alone is the exact input; when its tag differs between the years, D&A with one tag in both years stands in.
  let dc: Concept = 'depreciation'
  const da = [y, p].map((e) => (e ? atYear(f, 'da', e) : null))
  if (atYear(f, 'depreciation', y ?? '')?.tag !== atYear(f, 'depreciation', p ?? '')?.tag && da[0] && da[1] && da[0].tag === da[1].tag && da[0].tag !== 'Depreciation') {
    dc = 'da'
    if (da[0].mark === 'exact') r.subs.add(sub('depreciation', msg('Abschreibung inkl. Amortisation')))
  }
  const dep = (e?: string): number => g(dc, e) / (g(dc, e) + g('ppe', e))
  const depi = dep(p) / dep(y)
  const sgai = (g('sga', y) / sales(y)) / (g('sga', p) / sales(p))
  const lev = (e?: string): number => (g('currentLiabilities', e) + ltdNoncurrent(f, r, e)) / ta(e)
  const lvgi = lev(y) / lev(p)
  const tata = (g('netIncome', y) - g('cfo', y)) / ta(y)
  // The index asks whether the margin got worse; with a loss in either year the quotient says the opposite.
  if (!r.miss.size && (gm(p) <= 0 || gm(y) <= 0)) return { missing: [], reason: t('Rohmarge nicht positiv') }
  const m = -4.84 + 0.92 * dsri + 0.528 * gmi + 0.404 * aqi + 0.892 * sgi + 0.115 * depi - 0.172 * sgai + 4.679 * tata - 0.327 * lvgi
  return finish(r, m, { dsri, gmi, aqi, sgi, depi, sgai, tata, lvgi })
}

const M_LIMIT = -1.78
const Z_LIMITS = { z: [1.81, 2.99], z1: [1.23, 2.9], z2: [1.1, 2.6] } as const

function why(sc: Extract<Score, { missing: Concept[] }>): string {
  if (sc.reason) return sc.reason
  const label = (w: Why): string => `${t(NAMES[w.concept])} (${t(w.meaning)})`
  const blocked = (sc.why ?? []).filter((w) => !w.differs).map(label)
  const differs = (sc.why ?? []).filter((w) => w.differs).map(label)
  const absent = sc.missing.filter((c) => !sc.why?.some((w) => w.concept === c))
  const parts = [
    ...(absent.length ? [t('Bestandteil fehlt: {names}', { names: names(absent) })] : []),
    ...(differs.length ? [t('unterschiedliche Angaben in den beiden Jahren: {names}', { names: differs.join(', ') })] : []),
    ...(blocked.length ? [t('Ersatzwert mit anderer Bedeutung: {names}', { names: blocked.join(', ') })] : [])
  ]
  return parts.join('; ') || t('nicht berechenbar')
}

/** `short` (the rating): at most 8 facts (9 with the M-Score threshold); the zones become notes without figures. */
export function fillBalance(s: FactSheet, f: Fundamentals, cap: MarketCap | Gap, short = false, bookOnly = false): void {
  const what = t('Bilanz-Check')
  const y = f.yearEnds.at(-1)
  if (isFinance(f.sic)) { s.gaps.push({ what, reason: t('nicht sinnvoll bei Finanzfirmen') }); return }
  // Year-long flows come only from annual reports; a balance value at year end is repeated by every later 10-Q.
  const annual = y ? (atYear(f, 'revenue', y) ?? atYear(f, 'netIncome', y) ?? atYear(f, 'cfo', y)) : null
  if (!y || !annual) { s.gaps.push({ what, reason: t('Keine Jahreszahlen bei der SEC') }); return }
  const source = t('SEC ({form} vom {filed})', { form: annual.form, filed: annual.filed })

  const put = (label: string, value: number, unit: Unit, subs: string[] = [], digits?: number, comps: string[] = []): Fact | null => {
    const fact = addFact(s, { label, value, unit, source, date: y, digits })
    if (!fact) return null
    // The part is named: "net debt: substitute: only the current part" was read as if long-term debt lacked its non-current part.
    for (const m of subs) {
      const [part, meaning] = m.split('\u0000')
      limitNote(s, t('{label}: {part} ersatzweise: {meaning}', { label, part: t(NAMES[part as Concept]), meaning: t(meaning) }))
    }
    for (const m of comps) s.notes.push(t('{label}: zusammengesetzt: {meaning}', { label, meaning: t(m) }))
    return fact
  }
  const scored = (label: string, sc: Score, unit: Unit): number | null => {
    if ('missing' in sc) { s.gaps.push({ what: label, reason: why(sc) }); return null }
    return put(label, sc.value, unit, sc.subs, undefined, sc.comps) ? sc.value : null
  }

  const pio = piotroski(f)
  const label = t('Piotroski F-Score')
  if (scored(label, pio, 'count') !== null && 'of' in pio && pio.of !== undefined && pio.of < 9) {
    const score = s.facts.at(-1)
    const testable = put(t('Piotroski F-Score: prüfbare Punkte'), pio.of, 'count')
    // The ids sit next to both figures, so a sentence that quotes this note passes the number check.
    for (const u of pio.untestable ?? []) {
      s.notes.push(t('{label}: {n} [{nid}] von {of} [{oid}] prüfbaren Punkten, nicht prüfbar: {point} ({reason})', {
        label, n: pio.value, nid: score?.id ?? 0, of: pio.of, oid: testable?.id ?? 0, point: t(POINTS[u.point]),
        reason: t('nicht gemeldet: {names}', { names: names(u.missing) })
      }))
    }
  }

  const z = altman(f, cap, bookOnly)
  const v = z.variant ?? 'z2'
  const zLabel = { z: t('Altman Z-Score'), z1: t('Altman Z-Score (Buchwert statt Börsenwert)'), z2: t('Altman Z-Score (ohne Börsenwert)') }[v]
  const zv = scored(zLabel, z, 'ratio')
  if (zv !== null && short) {
    const [low, high] = Z_LIMITS[v]
    const at = { label: zLabel }
    s.notes.push(zv < low ? t('{label}: in der Gefahrenzone', at) : zv >= high ? t('{label}: in der sicheren Zone', at) : t('{label}: in der Grauzone', at))
  } else if (zv !== null) {
    const zones = {
      z: [t('Altman Z: Gefahrenzone unter'), t('Altman Z: sichere Zone ab')],
      z1: [t('Altman Z mit Buchwert: Gefahrenzone unter'), t('Altman Z mit Buchwert: sichere Zone ab')],
      z2: [t('Altman Z ohne Börsenwert: Gefahrenzone unter'), t('Altman Z ohne Börsenwert: sichere Zone ab')]
    }[v]
    put(zones[0], Z_LIMITS[v][0], 'ratio')
    put(zones[1], Z_LIMITS[v][1], 'ratio')
  }

  const m = scored(t('Beneish M-Score'), beneish(f), 'ratio')
  if (m !== null) {
    // Short: the threshold only where the M-Score sentence names it, so its figure can carry an id.
    const limit = !short || m > M_LIMIT ? put(t('Beneish M-Score: Prüfschwelle'), M_LIMIT, 'ratio') : null
    if (short && m <= M_LIMIT) s.notes.push(t('{label}: unter der Prüfschwelle', { label: t('Beneish M-Score') }))
    // The id sits in the sentence, so a model that copies it word for word passes the number check.
    if (m > M_LIMIT) s.notes.push(t('Der M-Score liegt über der Prüfschwelle −1,78 [{id}]. Die Kennzahl ist ein statistischer Hinweis, genauer hinzusehen, kein Befund.', { id: limit?.id ?? 0 }))
  }

  // A ratio: the function returns a number, a reason it cannot be had (string), or null to leave it out.
  const ratio = (label: string, unit: Unit, fn: (r: Reader) => number | string | null, digits?: number): Fact | null => {
    const r = reader(f, false)
    const out = fn(r)
    if (r.miss.size) s.gaps.push({ what: label, reason: t('Bestandteil fehlt: {names}', { names: names([...r.miss]) }) })
    else if (typeof out === 'string') s.gaps.push({ what: label, reason: out })
    else if (out !== null) return put(label, out, unit, [...r.subs], digits, [...r.comps])
    return null
  }
  const netDebt = t('Nettoschulden zu EBITDA')
  // Only one of the two debt figures is reported: the other counts as zero, and the sheet says so in words (design §2).
  const none = zeroDebt(f, y)
  const zero = none === 'longTermDebt'
    ? t('{label}: im Bericht vom {date} keine langfristigen Schulden ausgewiesen, als null gerechnet', { label: netDebt, date: annual.filed })
    : none
      ? t('{label}: im Bericht vom {date} keine kurzfristigen Schulden ausgewiesen, als null gerechnet', { label: netDebt, date: annual.filed })
      : null
  const nd = ratio(netDebt, 'ratio', (r) => {
    const net = netDebtWith(f, r, y)
    if (net === null) return t('Schulden nicht gemeldet')
    const ebitda = r.get('operatingIncome', y) + r.get('da', y)
    return ebitda > 0 ? net / ebitda : t('EBITDA nicht positiv')
  })
  if (nd && zero) limitNote(s, zero)
  if (nd && nd.value < 0) s.notes.push(t('Negative Nettoschulden: mehr Kasse als Finanzschulden.'))
  // All liabilities, not only debt: the label says so, so a model does not read it against debt-to-equity levels.
  ratio(t('Verbindlichkeiten zu Eigenkapital'), 'ratio', (r) => {
    const eq = r.get('equity', y)
    return eq > 0 ? r.get('liabilities', y) / eq : t('Eigenkapital nicht positiv')
  })
  ratio(t('Liquiditätsgrad'), 'ratio', (r) => r.get('currentAssets', y) / r.get('currentLiabilities', y))
  ratio(t('Zinsdeckung'), 'ratio', (r) => {
    const interest = r.get('interestExpense', y)
    return interest > 0 ? r.get('operatingIncome', y) / interest : t('Keine Zinsen gemeldet')
  })
  if (!short) ratio(t('Reichweite der Kasse in Monaten'), 'count', (r) => {
    const fcf = r.get('cfo', y) - r.get('capex', y)
    return fcf < 0 ? (r.get('cash', y) / -fcf) * 12 : null
  }, 1)
}

export const fillBalanceShort = (s: FactSheet, f: Fundamentals, cap: MarketCap | Gap, bookOnly = false): void => fillBalance(s, f, cap, true, bookOnly)
