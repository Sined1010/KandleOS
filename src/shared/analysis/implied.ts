// "What the price implies" (Was der Kurs unterstellt): the growth of revenue and free cash flow that today's market cap
// needs (reverse DCF on equity), next to the firm's own history and the market's spread. Never a value in money, never
// a price per share, never a percent gap to the market cap. Beta: Blume (1971) adjustment, 2/3 raw + 1/3.
import { asOfDay, isGap, type Daily, type Gap } from './asof.ts'
import { secHome } from './coverage.ts'
import { addFact, limitNote, type FactSheet, type Unit } from './facts.ts'
import type { MarketCap } from './marketCap.ts'
import { IMPLIED_REFERENCE } from './reference.ts'
import { relativeOf, LEAST, type PriceSeries } from '../compute/risk.ts'
import { impliedGrowth, presentValue } from '../compute/valuation.ts'
import { t } from '../i18n.ts'
import { atYear, back, isFinance, yearsBack, type Concept, type Fundamentals, type SecValue } from '../sec/normalize.ts'
import { names } from './balance.ts'

export { IMPLIED_REFERENCE }
const PREMIUM_PCT = 5
const DAY = 86400000
const BETA_BOUNDS = [0.5, 2.5] as const
const RATE_BOUNDS = [-10, 30] as const

/** `source` and `date`: the price series and the cut-off day the weekly returns come from. */
type Beta = { beta: number; raw: number; weeks: number; clamped: boolean; source: string; date: string }

/** Monday of the ISO week of a calendar day. */
function weekOf(day: string): string {
  const ms = Date.parse(day)
  return new Date(ms - ((new Date(ms).getUTCDay() + 6) % 7) * DAY).toISOString().slice(0, 10)
}

/** Last close of each ISO week, the five years up to the cut-off, keyed by the week's Monday. */
function weekly(d: Daily, asOf: number): Map<string, number> {
  const from = Date.parse(asOfDay(asOf, d.timeZone)) - 1826 * DAY
  const out = new Map<string, number>()
  for (const c of d.candles) {
    if (c.time > asOf) continue
    const day = asOfDay(c.time, d.timeZone)
    if (Date.parse(day) >= from) out.set(weekOf(day), c.close)
  }
  return out
}

/** Weekly beta against an index over five years, adjusted (2/3 x raw + 1/3) and kept within 0.5 to 2.5. */
export function weeklyBeta(d: Daily, bench: Daily, asOf: number): Beta | Gap {
  const what = t('Beta')
  const a = weekly(d, asOf)
  const b = weekly(bench, asOf)
  const weeks = [...a.keys()].filter((w) => b.has(w)).sort()
  // No figure: the reason ends up in a note the model may copy.
  if (weeks.length - 1 < LEAST.beta) return { what, reason: t('Zu wenige Wochenrenditen') }
  const series = (label: string, m: Map<string, number>): PriceSeries => ({ label, dates: weeks, values: weeks.map((w) => m.get(w) ?? null), perYear: 52 })
  const rel = relativeOf(series(d.symbol, a), series(bench.symbol, b))
  if ('error' in rel) return { what, reason: t('nicht berechenbar') }
  const adjusted = (2 / 3) * rel.beta + 1 / 3
  const beta = Math.min(BETA_BOUNDS[1], Math.max(BETA_BOUNDS[0], adjusted))
  return { beta, raw: rel.beta, weeks: rel.returns, clamped: beta !== adjusted, source: d.source, date: asOfDay(asOf, d.timeZone) }
}

const revenue = (f: Fundamentals, end: string): number | undefined => {
  const v = atYear(f, 'revenue', end)?.value
  return v !== undefined && v > 0 ? v : undefined
}
/** Compound yearly revenue growth (percent) over n years up to `end`, or undefined. */
export function cagr(f: Fundamentals, end: string, n: number): number | undefined {
  const e0 = back(f, end, n)
  const r0 = e0 && revenue(f, e0)
  const r1 = revenue(f, end)
  return r0 && r1 ? ((r1 / r0) ** (1 / n) - 1) * 100 : undefined
}

/** Low, middle (median) and high of the rolling 3-year revenue growth rates, each held within -10 to +30 percent; `clamped` when any was held. */
export function historyRange(f: Fundamentals): { low: number; mid: number; high: number; years: number; clamped: boolean } | Gap {
  const last = f.yearEnds.at(-1)
  // The last 10 years: revenues from 10 years back, so rates end within 7 years of the last year end.
  const within = (e: string, n: number): boolean => !!last && yearsBack(last, e) <= n + 30 / 365.25
  const years = f.yearEnds.filter((e) => within(e, 10) && revenue(f, e) !== undefined).length
  const raw = f.yearEnds.filter((e) => within(e, 7)).flatMap((e) => cagr(f, e, 3) ?? [])
  const rates = raw.map((g) => Math.min(RATE_BOUNDS[1], Math.max(RATE_BOUNDS[0], g))).sort((x, y) => x - y)
  if (years < 4 || !rates.length) return { what: t('Eigene Umsatzentwicklung'), reason: t('Weniger als {n} Jahre Umsatz', { n: 4 }) }
  const m = rates.length >> 1
  const clamped = raw.some((g) => g < RATE_BOUNDS[0] || g > RATE_BOUNDS[1])
  return { low: rates[0], mid: rates.length % 2 ? rates[m] : (rates[m - 1] + rates[m]) / 2, high: rates[rates.length - 1], years, clamped }
}

/** `short` (the rating): at most 8 facts – the implied growth with both shifts, the own middle, the distance and the reference. */
export function fillValuation(
  s: FactSheet, f: Fundamentals, cap: MarketCap | Gap, beta: Beta | Gap, rate: { pct: number; date: string } | Gap, replay: boolean, short = false
): void {
  const what = t('Was der Kurs unterstellt')
  const gap = (reason: string): void => void s.gaps.push({ what, reason })
  if (isFinance(f.sic)) return gap(t('nicht sinnvoll bei Finanzfirmen'))
  if (isGap(rate)) return gap(t('Bestandteil fehlt: {names}', { names: `${rate.what} (${rate.reason})` }))
  if (isGap(cap)) return gap(cap.reason)
  // Only the two sources tenYearFor knows: a rate of any other currency must never carry a wrong name.
  const rateSource = f.currency === 'USD' ? t('US-Finanzministerium (Zins 10 Jahre) und Beta') : f.currency === 'EUR' ? t('EZB-Zinskurve (zehnjährige Staatsanleihen, AAA) und Beta') : null
  if (!rateSource) return gap(t('Bestandteil fehlt: {names}', { names: `${t('Zins 10 Jahre')} (${t('Zins für {currency} nicht verfügbar', { currency: f.currency })})` }))

  const y = f.yearEnds.at(-1)
  const lastRev = y ? atYear(f, 'revenue', y) : null
  // Exactly the three newest year ends (by date), each with revenue, operating cash flow and capex; a hole is a gap, never an older year.
  const ends = y ? [back(f, y, 2), back(f, y, 1), y] : []
  const parts = ['revenue', 'cfo', 'capex'] as Concept[]
  const years = ends.map((e) => (e ? parts.map((c) => atYear(f, c, e)) : []))
  const holes = parts.flatMap((c, i) => {
    const bad = ends.filter((e, k) => e && (!years[k][i] || (c === 'revenue' && (years[k][i] as SecValue).value <= 0)))
    return bad.length ? [`${names([c])} (${bad.join(', ')})`] : []
  })
  if (!y) return gap(t('Bestandteil fehlt: {names}', { names: names(parts) }))
  // A whole year end missing is named as such, from the newest one whose predecessor is absent.
  const after = !ends[1] ? y : !ends[0] ? ends[1] : undefined
  if (after) return gap(t('Geschäftsjahr vor {date} fehlt', { date: after }))
  if (!lastRev || holes.length) return gap(t('Bestandteil fehlt: {names}', { names: holes.join('; ') }))
  const margin = years.reduce((sum, [r, c, x]) => sum + ((c as SecValue).value - (x as SecValue).value) / (r as SecValue).value, 0) / years.length
  if (!(margin > 0)) return gap(t('negativer freier Cashflow – Rechnung nicht möglich'))
  const base = margin * lastRev.value

  const real = isGap(beta) ? null : beta
  const b = real?.beta ?? 1
  const ratePct = rate.pct + b * PREMIUM_PCT
  if (!Number.isFinite(presentValue(base, 0, ratePct))) return gap(t('nicht berechenbar'))

  const source = t('SEC ({form} vom {filed})', { form: lastRev.form, filed: lastRev.filed }) + `; ${t('Börsenwert')} ${cap.date}`
  const put = (label: string, value: number, unit: Unit, date = cap.date, from = source): boolean => !!addFact(s, { label, value, unit, source: from, date })
  const growth = (label: string, r: ReturnType<typeof impliedGrowth>): void => {
    if (typeof r === 'number') put(label, r, 'pct')
    else if ('above' in r) put(t('{label}: mehr als', { label }), r.above, 'pct')
    else put(t('{label}: weniger als', { label }), r.below, 'pct')
  }

  const implied = impliedGrowth(base, ratePct, cap.value)
  const at = (shift: number): ReturnType<typeof impliedGrowth> => impliedGrowth(base, ratePct + shift, cap.value)
  // What the figure is, in words: a bare "implied growth" left readers asking of what and for how long (round 2).
  const main = t('Vom Kurs unterstelltes Wachstum des freien Cashflows im ersten Jahr, danach über zehn Jahre auslaufend')
  growth(main, implied)
  growth(t('Unterstelltes Wachstum bei einem um einen Punkt niedrigeren Abzinsungssatz'), at(-1))
  growth(t('Unterstelltes Wachstum bei einem um einen Punkt höheren Abzinsungssatz'), at(1))
  if (!short) put(t('Abzinsungssatz'), ratePct, 'pct', rate.date, rateSource)
  if (!real) s.notes.push(t('Beta eins angenommen: {reason}', { reason: (beta as Gap).reason }))
  else if (!short) {
    put(t('Beta (angepasst)'), real.beta, 'ratio', real.date, real.source)
    put(t('Beta (roh, Wochenrenditen)'), real.raw, 'ratio', real.date, real.source)
    if (real.clamped) s.notes.push(t('Das Beta wurde auf die feste Spanne begrenzt.'))
  }
  if (cap.approx && f.latest.shares?.meaning) limitNote(s, t('{label}: ersatzweise: {meaning}', { label: t('Börsenwert'), meaning: t(f.latest.shares.meaning) }))
  // Free cash flow has two parts, so its note names the one that was replaced.
  const subs = new Set(years.flatMap(([r, c, x]) => [['revenue', r], ['cfo', c], ['capex', x]] as const).filter(([, v]) => v?.mark === 'substitute').map(([c, v]) => `${c}\u0000${v?.meaning ?? v?.tag}`))
  for (const m of subs) {
    const [c, raw] = m.split('\u0000')
    const meaning = t(raw)
    limitNote(s, c === 'revenue' ? t('{label}: ersatzweise: {meaning}', { label: t('Umsatz'), meaning }) : t('{label}: {part} ersatzweise: {meaning}', { label: t('Freier Cashflow'), part: names([c as Concept]), meaning }))
  }

  const hist = historyRange(f)
  if (isGap(hist)) s.gaps.push(hist)
  else {
    if (!short) put(t('Eigenes Umsatzwachstum, Tief (rollierende 3 Jahre)'), hist.low, 'pct', y)
    put(t('Eigenes Umsatzwachstum, Mitte (rollierende 3 Jahre)'), hist.mid, 'pct', y)
    if (!short) put(t('Eigenes Umsatzwachstum, Hoch (rollierende 3 Jahre)'), hist.high, 'pct', y)
    if (hist.clamped) s.notes.push(t('Eigenes Umsatzwachstum: einzelne Raten auf die feste Spanne begrenzt'))
  }
  if (!short) for (const [n, label] of [[3, t('Umsatzwachstum pro Jahr, 3 Jahre')], [5, t('Umsatzwachstum pro Jahr, 5 Jahre')]] as const) {
    const g = cagr(f, y, n)
    if (g === undefined) s.gaps.push({ what: label, reason: t('Weniger als {n} Jahre Umsatz', { n: n + 1 }) })
    else put(label, g, 'pct', y)
  }
  const dist = t('Abstand des unterstellten Wachstums zur Mitte (Prozentpunkte)')
  if (isGap(hist)) s.gaps.push({ what: dist, reason: hist.reason })
  else if (typeof implied !== 'number') s.gaps.push({ what: dist, reason: t('Wachstum außerhalb der Suchgrenze') })
  else {
    const d = implied - hist.mid
    put(dist, d, 'ratio')
    s.notes.push(t('Verglichen wird mit dem eigenen Umsatzwachstum, nicht mit dem freien Cashflow.'))
    // Notes without figures: most firms sit above their own history, so only a position outside the market's middle half stands out.
    if (IMPLIED_REFERENCE.firms > 0) {
      const { q1, q3 } = IMPLIED_REFERENCE
      s.notes.push(d > q3 ? t('Der Abstand liegt über der mittleren Hälfte des Marktes.') : d < q1 ? t('Der Abstand liegt unter der mittleren Hälfte des Marktes.') : t('Der Abstand liegt innerhalb der mittleren Hälfte des Marktes.'))
      s.notes.push(t('Bei den meisten Firmen liegt das unterstellte Wachstum über der eigenen Geschichte; erst ein Abstand außerhalb der mittleren Hälfte des Marktes ist auffällig.'))
    }
  }

  const ref = IMPLIED_REFERENCE
  if (ref.firms > 0) {
    const label = (part: string): string => t('Markt-Referenz: Abstand zur Mitte, {part} (Prozentpunkte)', { part })
    // No figure in the source: a model copies it, and an untagged figure is marked.
    const refSource = t('KandleOS-Prüfstand (US-Firmen)')
    for (const [part, value] of [[t('Median'), ref.median], [t('unteres Quartil'), ref.q1], [t('oberes Quartil'), ref.q3]] as const)
      addFact(s, { label: label(part), value, unit: 'ratio', source: refSource, date: ref.date })
    if (!short) addFact(s, { label: t('Markt-Referenz: Zahl der Firmen'), value: ref.firms, unit: 'count', source: refSource, date: ref.date })
    if (replay) s.notes.push(t('Referenz vom {date}; sie kann nach dem Stichtag entstanden sein.', { date: ref.date }))
    if (/^(20|40)-F/.test(f.lastAnnual?.form ?? '') || secHome(s.symbols[0] ?? '')) s.notes.push(t('Die Markt-Referenz stammt von US-Firmen.'))
  }
}
