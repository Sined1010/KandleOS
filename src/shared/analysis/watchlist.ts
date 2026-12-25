// Watchlist review: the values of a folder as one equal-weighted portfolio, daily candles (cut to the cut-off) in,
// fact sheet out. Code computes every figure, order and cluster; the model only writes about them.
import { portfolioRiskOf } from '../compute/portfolio.ts'
import { PORTFOLIO } from '../compute/limits.ts'
import { riskOf } from '../compute/risk.ts'
import { t } from '../i18n.ts'
import { asOfDay, isGap, type Daily, type Gap } from './asof.ts'
import { addFact, newSheet, type FactSheet } from './facts.ts'
import { adjustNote, currencyNote, dedupeNotes, lastYear, notesOf, reasonOf, WINDOWS, yearSeries } from './methods.ts'
import { isCrypto } from '../types.ts'

export const WATCH_MIN = 2
export const WATCH_MAX = PORTFOLIO.holdings
/** Closes a value needs in the last year; fewer would cut the period all values share. */
export const WATCH_LEAST = 60
/** Daily returns correlated at or above this belong to one cluster. */
export const CLUSTER_AT = 0.7

const DAY_MS = 86400_000

export function watchlistSheet(items: (Daily | Gap)[], bench: Daily | Gap, asOf: number, lang: 'de' | 'en'): FactSheet {
  const gaps = items.filter(isGap)
  const enough = (d: Daily) => lastYear(d).candles.length >= WATCH_LEAST
  const usable = items.filter((x): x is Daily => !isGap(x) && enough(x))
  const s = newSheet('watchlist', usable.map((d) => d.symbol), asOf, lang)
  s.gaps.push(...gaps)
  for (const d of items) if (!isGap(d) && !enough(d)) s.gaps.push({ what: d.symbol, reason: t('Zu wenige Kurse für das Depot') })
  if (usable.length < WATCH_MIN) {
    s.gaps.push({ what: t('Watchlist-Prüfung'), reason: t('Es braucht mindestens zwei Werte mit Kursen') })
    return s
  }
  const today = asOfDay(asOf)
  const source = [...new Set(usable.map((d) => d.source))].join(', ')
  addFact(s, { label: t('Anzahl Werte'), value: usable.length, unit: 'count', source, date: today })
  addFact(s, { label: t('Gewicht je Wert (gleich verteilt)'), value: 100 / usable.length, unit: 'pct', source, date: today })

  const series = usable.map(yearSeries)
  const bseries = isGap(bench) ? null : yearSeries(bench)
  // The portfolio's year ends and starts on days all values have: one a day ahead of the others would leave it short.
  const days = usable.map((d) => d.candles.map((c) => asOfDay(c.time, d.timeZone)))
  const sets = days.map((x) => new Set(x))
  const shared = usable.map((d, k) => yearSeries({ ...d, candles: d.candles.filter((_, i) => sets.every((x) => x.has(days[k][i]))) }))
  const p = portfolioRiskOf(shared.map((x) => ({ series: x, weight: 1 / usable.length })), bseries ? { benchmark: bseries } : {})
  if (isGap(bench)) s.gaps.push(bench)
  const to = 'error' in p ? today : p.risk.to
  const at = { source, date: to }
  if ('error' in p) s.gaps.push({ what: t('Watchlist-Prüfung'), reason: reasonOf(p.error) })
  else {
    const r = p.risk
    for (const [key, label] of WINDOWS)
      addFact(s, { label: t('Depot: Rendite {window}', { window: label() }), value: r.windows.find((w) => w.window === key)?.return_pct, unit: 'pct', needsDirection: true, ...at })
    addFact(s, { label: t('Depot: Volatilität (aufs Jahr gerechnet)'), value: r.volatility_pct, unit: 'pct', ...at })
    addFact(s, { label: t('Depot: größter Rückgang'), value: r.max_drawdown?.depth_pct ?? 0, unit: 'pct', ...at })
    addFact(s, { label: t('Depot: VaR 95 %, 1 Tag'), value: r.var_95_1d_pct, unit: 'pct', signless: true, ...at })
    addFact(s, { label: t('Effektive Anzahl Werte nach Gewicht'), value: p.effective_holdings.by_weight, unit: 'ratio', ...at })
    addFact(s, { label: t('Effektive Anzahl Werte nach Risiko'), value: p.effective_holdings.by_risk, unit: 'ratio', ...at })
    if (p.benchmark && !isGap(bench)) {
      addFact(s, { label: t('Depot: Beta zu {bench}', { bench: bench.symbol }), value: p.benchmark.beta, unit: 'ratio', ...at })
      addFact(s, { label: t('Depot: Korrelation zu {bench}', { bench: bench.symbol }), value: p.benchmark.correlation, unit: 'ratio', ...at })
    }
    // The compute part words a failed beta as a note; a gap says it in the sheet's language.
    const noBeta = p.notes.find((n) => n.startsWith('no beta: '))
    if (noBeta && !isGap(bench)) s.gaps.push({ what: t('Depot: Beta zu {bench}', { bench: bench.symbol }), reason: reasonOf(noBeta.slice('no beta: '.length)) })
    s.notes.push(...notesOf(p.notes.filter((n) => n !== noBeta)), ...notesOf(r.notes))
    s.notes.push(t('Depot-Zeitraum (gemeinsame Handelstage): {from} bis {to}', { from: r.from, to: r.to }))
    // The value whose first day is the latest sets the start; named when it cuts off more than a week.
    const firsts = series.map((x) => x.dates[0])
    const latest = firsts.indexOf([...firsts].sort().at(-1)!)
    if (Date.parse(r.from) - Date.parse([...firsts].sort()[0]) > 7 * DAY_MS)
      s.notes.push(t('Der Depot-Zeitraum beginnt erst, weil {symbol} erst seit {date} Kurse hat', { symbol: usable[latest].symbol, date: firsts[latest] }))
  }

  // Per value: its share of the portfolio's risk, its volatility and its return.
  const known = new Map<string, number>() // `${symbol} ${share | volatility}` → figure
  usable.forEach((d, k) => {
    const r = riskOf(series[k])
    if ('error' in r) {
      s.gaps.push({ what: d.symbol, reason: reasonOf(r.error) })
      return
    }
    // A price that does not move has no risk to share: a gap, not a share of 0.
    const share = 'error' in p || r.volatility_pct === 0 ? null : p.holdings[k].variance_share_pct
    const f = addFact(s, { label: t('{symbol}: Anteil am Depot-Risiko', { symbol: d.symbol }), value: share, unit: 'pct', ...at })
    if (f) known.set(`${d.symbol} share`, f.value)
    // A young listing has less than a year: its figures are named by their start and stay out of the order.
    const full = lastYear(d).full
    const since = { symbol: d.symbol, date: r.from }
    const vat = { source: d.source, date: r.to }
    const vol = addFact(s, { label: full ? t('{symbol}: Volatilität 1 Jahr', since) : t('{symbol}: Volatilität seit {date}', since), value: r.volatility_pct, unit: 'pct', ...vat })
    if (vol && full) known.set(`${d.symbol} volatility`, vol.value)
    const v = series[k].values
    const ret = ((v[v.length - 1] as number) / (v[0] as number) - 1) * 100
    addFact(s, {
      label: full ? t('{symbol}: Rendite {window}', { symbol: d.symbol, window: t('1 Jahr') }) : t('{symbol}: Rendite seit {date}', since),
      value: ret,
      unit: 'pct',
      needsDirection: true,
      ...vat
    })
  })

  if (!('error' in p)) {
    const { labels, matrix } = p.correlation
    const pairs: { a: number; b: number; value: number }[] = []
    for (let a = 0; a < labels.length; a++)
      for (let b = a + 1; b < labels.length; b++) {
        const value = matrix[a][b]
        if (value !== null) pairs.push({ a, b, value })
      }
    const mean = pairs.length ? pairs.reduce((sum, x) => sum + x.value, 0) / pairs.length : null
    addFact(s, { label: t('Mittlere Korrelation der Tagesrenditen'), value: mean, unit: 'ratio', ...at })
    for (const x of [...pairs].sort((m, n) => n.value - m.value).slice(0, 5))
      addFact(s, { label: t('Korrelation der Tagesrenditen {a} / {b}', { a: labels[x.a], b: labels[x.b] }), value: x.value, unit: 'ratio', ...at })
    addFact(s, { label: t('Klumpen-Schwelle (Korrelation)'), value: CLUSTER_AT, unit: 'ratio', source: 'KandleOS', date: to })

    // Clusters: values linked by pairs at or above the threshold, linked through others too.
    const group = labels.map((_, i) => i)
    const root = (i: number): number => (group[i] === i ? i : (group[i] = root(group[i])))
    for (const x of pairs) if (x.value >= CLUSTER_AT) group[root(x.a)] = root(x.b)
    const clusters = [...new Set(group.map((_, i) => root(i)))].map((r) => labels.filter((_, i) => root(i) === r)).filter((c) => c.length >= 2)
    for (const c of clusters) s.notes.push(t('Klumpen: {symbols}', { symbols: c.join(', ') }))
    if (!clusters.length) s.notes.push(t('Keine Klumpen über der Schwelle'))
  }

  // Orders come from code: models get them wrong.
  const rank = (key: string, text: (order: string) => string, lowFirst: boolean) => {
    const have = usable.filter((d) => known.has(`${d.symbol} ${key}`))
    if (have.length < 2) return
    const of = (d: Daily) => known.get(`${d.symbol} ${key}`)!
    have.sort((a, b) => (lowFirst ? of(a) - of(b) : of(b) - of(a)))
    const without = usable.filter((d) => !have.includes(d)).map((d) => d.symbol)
    s.notes.push(text(have.map((d) => d.symbol).join(', ')) + (without.length ? t('; ohne vergleichbaren Wert: {symbols}', { symbols: without.join(', ') }) : ''))
  }
  rank('share', (order) => t('Reihenfolge nach Anteil am Depot-Risiko, höchster zuerst: {order}', { order }), false)
  rank('volatility', (order) => t('Reihenfolge nach Volatilität 1 Jahr, niedrigste zuerst: {order}', { order }), true)
  if (new Set(usable.map((d) => (isCrypto(d.symbol) ? 'crypto' : (d.timeZone ?? 'UTC')))).size > 1)
    s.notes.push(t('Die Werte handeln zu verschiedenen Tageszeiten: die Korrelation der Tagesrenditen unterschätzt ihren Zusammenhang'))
  currencyNote(s, usable)
  for (const d of usable) adjustNote(s, d)
  dedupeNotes(s)
  return s
}
