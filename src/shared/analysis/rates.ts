import { riskOf } from '../compute/risk.ts'
import { t } from '../i18n.ts'
import { isGap, type Daily, type Gap } from './asof.ts'
import { addFact, type FactSheet } from './facts.ts'
import { lastYear, yearSeries } from './methods.ts'
import type { Rates, ShortRate } from './rateCurrency.ts'

export function shortRate(r: Rates | Gap): ShortRate {
  if (isGap(r)) return { what: t('Risikofreier Zins'), reason: r.reason }
  const m3 = r.levels.m3
  return m3 ? { ...m3, source: r.source } : { what: t('Risikofreier Zins'), reason: t('Kein Wert bis zum Stichtag') }
}

/** Returns true when at least one rate fact was written. */
export function fillRates(s: FactSheet, r: Rates | Gap): boolean {
  if (isGap(r)) {
    s.gaps.push(r)
    return false
  }
  const [before, at] = [s.facts.length, { source: r.source, date: r.now.day }]
  const levels = [
    ['m3', t('Zins 3 Monate')],
    ['y2', t('Zins 2 Jahre')],
    ['y10', t('Zins 10 Jahre')]
  ] as const
  for (const [k, label] of levels) addFact(s, { label, value: r.levels[k]?.pct, unit: 'pct', source: r.source, date: r.levels[k]?.date ?? r.now.day })
  const wrote = s.facts.length > before
  // Changes are differences of two rates in percentage points, shown as a plain ratio (no "%").
  for (const [k, name] of [['y2', t('Zins 2 Jahre')], ['y10', t('Zins 10 Jahre')]] as const)
    for (const [ago, months] of [[r.ago3m, t('3 Monate')], [r.ago12m, t('12 Monate')]] as const) {
      const label = t('{name}, Veränderung {months} (Prozentpunkte)', { name, months })
      const [a, b] = [r.now[k], ago?.[k]]
      if (typeof a === 'number' && typeof b === 'number') addFact(s, { label, value: Math.round((a - b) * 100) / 100, unit: 'ratio', ...at })
      else s.gaps.push({ what: label, reason: t('Kein Wert bis zum Stichtag') })
    }
  const inf = r.inflation
  if (isGap(inf)) s.gaps.push(inf)
  else {
    const reported = inf.kind === 'reported'
    addFact(s, { label: reported ? t('Inflation Euroraum (gegenüber Vorjahr)') : t('Inflationserwartung 10 Jahre (Markt)'), value: inf.pct, unit: 'pct', source: inf.source, date: inf.date })
    if (reported) s.notes.push(t('Inflation: heutiger Stand der Reihe; kann nach dem Stichtag noch korrigiert worden sein'))
  }
  if (r.reported) {
    if (isGap(r.reported)) s.gaps.push(r.reported)
    else addFact(s, { label: t('Inflation USA (gegenüber Vorjahr, damaliger Stand)'), value: r.reported.pct, unit: 'pct', source: r.reported.source, date: r.reported.date })
  }
  if (isGap(r.deposit)) s.gaps.push(r.deposit)
  else if (r.deposit) addFact(s, { label: t('EZB-Einlagesatz'), value: r.deposit.pct, unit: 'pct', source: r.source, date: r.deposit.date })
  if (r.now.m3 !== null && r.now.y10 !== null && r.now.m3 > r.now.y10) s.notes.push(t('Kurzfristige Zinsen liegen über langfristigen (inverse Zinskurve)'))
  return wrote
}

/** The index's return and volatility over the same window as a peer's (fillPeer); no index, nothing (fillRisk has the gap). */
export function fillMarket(s: FactSheet, bench: Daily | Gap): void {
  if (isGap(bench)) return
  const r = riskOf(yearSeries(bench))
  if ('error' in r) return
  const at = { source: bench.source, date: r.to }
  const full = lastYear(bench).full
  const since = { symbol: bench.symbol, date: r.from }
  if (full) addFact(s, { label: t('{symbol}: Rendite {window}', { symbol: bench.symbol, window: t('1 Jahr') }), value: r.windows.find((w) => w.window === '1 year')?.return_pct, unit: 'pct', needsDirection: true, ...at })
  addFact(s, { label: full ? t('{symbol}: Volatilität 1 Jahr', since) : t('{symbol}: Volatilität seit {date}', since), value: r.volatility_pct, unit: 'pct', ...at })
}
