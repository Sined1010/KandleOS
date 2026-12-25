// The analysis methods of stage 1a as fixed steps: daily candles (already cut to the cut-off) in, fact sheet out.
// Code computes every figure; the model later only writes about them (design 2026-12-10, "Stufe 1 im Detail").
import { atr, bollinger, macd, rsi, sma } from '../../renderer/src/lib/indicators.ts'
import { wall } from '../calendar.ts'
import { correlate } from '../compute/correlation.ts'
import { relativeOf, riskOf, type PriceSeries } from '../compute/risk.ts'
import type { Filing, InsiderDeal, NewsItem } from '../events.ts'
import { t } from '../i18n.ts'
import type { SecInsider } from '../sec/form4.ts'
import { currentPatterns, findPatterns, PATTERN_NAME } from '../patterns.ts'
import { isCrypto, type Candle } from '../types.ts'
import { asOfDay, isGap, type Daily, type Gap } from './asof.ts'
import { benchmarkFor } from './coverage.ts'
import { priceUnit } from './marketCap.ts'
import { addFact, cleanNews, newSheet, type FactSheet } from './facts.ts'
// rates.ts imports this file; its functions are only called at run time, so the cycle is safe.
import { fillMarket, fillRates, shortRate } from './rates.ts'
import type { Rates } from './rateCurrency.ts'

type Lang = 'de' | 'en'
/** `missing`: parts whose source gave nothing (no key, no source, no answer); their empty lists mean unknown, not none. */
export type Events = { deals: InsiderDeal[]; filings: Filing[]; news: NewsItem[]; gaps: Gap[]; missing?: string[]; /** who gives the deal list, also when it did not answer */ source?: 'BaFin' | 'Finnhub'; insider?: SecInsider }

/** The source of the SEC's insider facts, the same in both languages: saved sheets are recognised by it. */
export const INSIDER_SOURCE = 'SEC (Insider)'
/** The SEC's gap for a firm without insider filings; withInsider compares against it. */
export const noInsiderFilings = (): string => t('Keine Insider-Meldungen dieser Firma bei der SEC gefunden')

/** SEC filings over the events: they replace Finnhub's insiders or its gap; BaFin's, figures or gap, stay beside them. */
export function withInsider(ev: Events, sec: SecInsider | Gap | null): Events {
  if (!sec) return ev
  if (isGap(sec) && ev.source === 'Finnhub' && !ev.deals.length && !ev.missing?.includes('insider') && sec.reason === noInsiderFilings())
    // Finnhub's empty list for a firm without insider filings at the SEC is unknown, not 0.
    return { ...ev, missing: [...(ev.missing ?? []), 'insider'], gaps: [...ev.gaps, sec] }
  if (isGap(sec)) return ev.source === 'BaFin' ? ev : { ...ev, gaps: ev.gaps.map((g) => (g.what === t('Insider') ? { ...g, reason: sec.reason } : g)) }
  // Without an answer BaFin's empty list means unknown: kept, it would read as "0" once 'insider' is no longer missing.
  const bafin = ev.source === 'BaFin' && !ev.missing?.includes('insider')
  return {
    ...ev,
    insider: sec,
    ...(!bafin && { deals: [], source: undefined }),
    missing: ev.missing?.filter((p) => p !== 'insider'),
    gaps: ev.gaps.flatMap((g) => {
      const left = ev.source === 'BaFin' ? [t('Insider (BaFin)')] : []
      const parts = g.what === t('Insider') ? left : g.what === t('Events') ? [...left, t('8-K'), t('Nachrichten')] : [g.what]
      return parts.map((what) => ({ what, reason: g.reason }))
    })
  }
}

const dayOf = (d: Daily, time: number): string => wall(time, d.timeZone ?? 'UTC').date

/**
 * The candles of the last years by the calendar, as the 1-year return counts it: from the last close on or before the
 * same day that many years earlier (a fixed count of sessions falls short where an exchange trades more days, as Xetra).
 * `full`: the prices reach back that far.
 */
export function lastYears(d: Daily, years: number): { candles: Candle[]; full: boolean } {
  const c = d.candles
  if (!c.length) return { candles: [], full: false }
  const [y, m, day] = dayOf(d, c[c.length - 1].time).split('-').map(Number)
  const lastDay = new Date(Date.UTC(y - years, m, 0)).getUTCDate()
  const start = new Date(Date.UTC(y - years, m - 1, Math.min(day, lastDay))).toISOString().slice(0, 10)
  const base = c.findLastIndex((x) => dayOf(d, x.time) <= start)
  return { candles: c.slice(Math.max(base, 0)), full: base >= 0 }
}
export const lastYear = (d: Daily): { candles: Candle[]; full: boolean } => lastYears(d, 1)
export const yearSeries = (d: Daily): PriceSeries => toPriceSeries({ ...d, candles: lastYear(d).candles })
const lastOf = (values: number[]): number => values[values.length - 1]

/** The copied compute part (src/shared/compute) explains in English; a German sheet gets the gist in German. */
export function reasonOf(error: string): string {
  if (/at or below zero/.test(error)) return t('Ein Kurs liegt bei null oder darunter')
  if (/does not move/.test(error)) return t('Der Vergleichswert bewegt sich in diesem Zeitraum nicht')
  if (/need|share|fewer|least/.test(error)) return t('Zu wenige Kurse für diese Kennzahl')
  return error
}

/** A note of the copied compute part in the sheet's language; none for alpha, which the sheet does not carry. */
export function noteOf(note: string): string | null {
  let m: RegExpExecArray | null
  if (/\balpha\b/.test(note)) return null
  if ((m = /^the (\S+) move on (\S+) looks like an unadjusted split/.exec(note)))
    return t('Die Bewegung von {move} am {date} sieht nach einem nicht bereinigten Split oder einem Datenfehler aus; die Kennzahlen erst nach Prüfung verwenden', { move: m[1], date: m[2] })
  if ((m = /^volatility, Sharpe and Sortino need at least (\d+) daily returns; there are (\d+)/.exec(note)))
    return t('Volatilität, Sharpe und Sortino brauchen mindestens {need} Tagesrenditen; vorhanden sind {n}', { need: m[1], n: m[2] })
  if ((m = /^VaR and expected shortfall need at least (\d+) daily returns; there are (\d+)/.exec(note)))
    return t('VaR und Expected Shortfall brauchen mindestens {need} Tagesrenditen; vorhanden sind {n}', { need: m[1], n: m[2] })
  if ((m = /^expected shortfall rests on (\d+) worst days only/.exec(note))) return t('Der Expected Shortfall beruht nur auf den {k} schlechtesten Tagen', { k: m[1] })
  if ((m = /^aligned on the (\d+)-session calendar/.exec(note)))
    return t('Auf die {n} Handelstage im Jahr abgeglichen, an denen beide handeln; eine Rendite über eine Lücke umfasst mehrere Tage', { n: m[1] })
  return note
}
export const notesOf = (notes: string[]): string[] => notes.flatMap((n) => noteOf(n) ?? [])

/** The last `lastN` closes as a dated series for the risk figures. */
export function toPriceSeries(d: Daily, lastN?: number): PriceSeries {
  const c = lastN === undefined ? d.candles : d.candles.slice(-lastN)
  return { label: d.symbol, dates: c.map((x) => dayOf(d, x.time)), values: c.map((x) => x.close), perYear: isCrypto(d.symbol) ? 365 : 252 }
}

const tooFew = (n: number): string => t('zu wenig Kurse ({n})', { n: String(n) })

/** Shares only: their prices are adjusted for splits, not dividends, and a source may change that afterwards. */
export function adjustNote(s: FactSheet, d: Daily): void {
  if (!isCrypto(d.symbol)) s.notes.push(t('Kurse um Splits bereinigt, Dividenden nicht eingerechnet; die Quelle kann die Bereinigung rückwirkend ändern'))
}

/** For a sheet several methods fill: the ids run on, so each fill adds to the facts already there. `replay`: the SEC's name is the one of that day, and called so by every method. */
export function dedupeNotes(s: FactSheet, replay = false): void {
  const sec = t('Name laut SEC: {name}', { name: '' })
  s.notes = [...new Set(s.notes.map((n) => (replay && n.startsWith(sec) ? t('Name am Stichtag: {name}', { name: n.slice(sec.length) }) : n)))]
}

export function technicalSheet(d: Daily, asOf: number, lang: Lang): FactSheet {
  const s = newSheet('technical', [d.symbol], asOf, lang)
  fillTechnical(s, d)
  return s
}

export function fillTechnical(s: FactSheet, d: Daily): void {
  const c = d.candles
  if (c.length < 30) {
    s.gaps.push({ what: t('Technische Analyse {symbol}', { symbol: d.symbol }), reason: tooFew(c.length) })
    return
  }
  const at = { source: d.source, date: dayOf(d, lastOf(c.map((x) => x.time))) }
  const closes = c.map((x) => x.close)
  const close = lastOf(closes)
  const price = (label: string, value: number) => addFact(s, { label, value, unit: 'price', currency: d.currency, ...at })
  const pct = (label: string, value: number) => addFact(s, { label, value, unit: 'pct', ...at })
  price(t('Schlusskurs'), close)
  // Models guess the day's and the averages' direction when the sheet does not say it (PFE, SAP.DE on 20.12.).
  pct(t('Veränderung zum Vortag'), (close / closes[closes.length - 2] - 1) * 100)

  const averages: Record<number, number[]> = {}
  for (const p of [20, 50, 200]) {
    if (closes.length < p) {
      s.gaps.push({ what: `SMA ${p}`, reason: tooFew(closes.length) })
      continue
    }
    averages[p] = sma(closes, p)
    price(`SMA ${p}`, lastOf(averages[p]))
    pct(t('Abstand Kurs zu SMA {p}', { p: String(p) }), (close / lastOf(averages[p]) - 1) * 100)
    if (p === 20) continue
    const move = t('SMA {p}, Veränderung über 5 Handelstage', { p: String(p) })
    const before = averages[p][averages[p].length - 6]
    if (Number.isFinite(before)) pct(move, (lastOf(averages[p]) / before - 1) * 100)
    else s.gaps.push({ what: move, reason: tooFew(closes.length) })
  }
  if (averages[200]) {
    const diff = closes.map((_, i) => averages[50][i] - averages[200][i])
    for (let i = diff.length - 1; i > 0; i--) {
      if (!Number.isFinite(diff[i - 1])) break
      if (Math.sign(diff[i]) !== Math.sign(diff[i - 1]) && diff[i] !== 0) {
        const kind = diff[i] > 0 ? t('Golden Cross (SMA 50 über SMA 200)') : t('Death Cross (SMA 50 unter SMA 200)')
        s.notes.push(t('Letzte Kreuzung: {kind} am {date}', { kind, date: dayOf(d, c[i].time) }))
        break
      }
    }
  }

  // Without any loss RSI comes out as 100, which would read as "overbought" for a price that never moved.
  const recent = closes.slice(-15)
  const strength = lastOf(rsi(closes, 14))
  const flat = strength === 100 && recent.every((v) => v === recent[0])
  addFact(s, { label: 'RSI 14', value: flat ? null : strength, unit: 'ratio', digits: 1, ...at })
  const m = macd(closes, 12, 26, 9)
  addFact(s, { label: t('MACD (12, 26, 9) Linie'), value: lastOf(m.line), unit: 'price', ...at })
  addFact(s, { label: t('MACD (12, 26, 9) Signal'), value: lastOf(m.signal), unit: 'price', ...at })
  addFact(s, { label: t('MACD (12, 26, 9) Histogramm'), value: lastOf(m.hist), unit: 'price', ...at })
  const range = lastOf(atr(c, 14))
  price('ATR 14', range)
  pct(t('ATR 14 in % vom Kurs'), (range / close) * 100)
  const b = bollinger(closes, 20, 2)
  price(t('Bollinger (20, 2) oben'), lastOf(b.upper))
  price(t('Bollinger (20, 2) unten'), lastOf(b.lower))
  const percentB = (close - lastOf(b.lower)) / (lastOf(b.upper) - lastOf(b.lower))
  addFact(s, { label: t('Bollinger %B (Lage im Band, 0 = unten, 1 = oben)'), value: percentB, unit: 'ratio', ...at })
  // Models read a %B outside 0 to 1 as "near the middle"; the sheet says where the close is.
  if (percentB < 0) s.notes.push(t('Schlusskurs unter dem unteren Bollinger-Band'))
  if (percentB > 1) s.notes.push(t('Schlusskurs über dem oberen Bollinger-Band'))

  const { candles: year, full } = lastYear(d)
  const hi = year.reduce((a, x) => (x.high > a.high ? x : a))
  const lo = year.reduce((a, x) => (x.low < a.low ? x : a))
  // A young listing has less than a year: its high and low are named by their start, never "52 weeks".
  const since = { date: dayOf(d, year[0].time) }
  price(full ? t('52-Wochen-Hoch') : t('Hoch seit {date}', since), hi.high)
  pct(full ? t('Abstand Kurs zum 52-Wochen-Hoch') : t('Abstand Kurs zum Hoch seit {date}', since), (close / hi.high - 1) * 100)
  price(full ? t('52-Wochen-Tief') : t('Tief seit {date}', since), lo.low)
  pct(full ? t('Abstand Kurs zum 52-Wochen-Tief') : t('Abstand Kurs zum Tief seit {date}', since), (close / lo.low - 1) * 100)
  s.notes.push(t('Hoch am {high}, Tief am {low}', { high: dayOf(d, hi.time), low: dayOf(d, lo.time) }))
  // Models name the marks in the wrong order (PLTR 20.12.: SMA 20 before the higher SMA 50 on the way down); a mark on the close breaks first when it falls.
  // No Bollinger bands: they move every day and lie close to the price (PLTR: 0.7 %), no mark for a trigger.
  const marks: [string, number][] = [
    ...[20, 50, 200].filter((p) => averages[p]).map((p): [string, number] => [`SMA ${p}`, lastOf(averages[p])]),
    [full ? t('52-Wochen-Hoch') : t('Hoch seit {date}', since), hi.high],
    [full ? t('52-Wochen-Tief') : t('Tief seit {date}', since), lo.low]
  ]
  // A semicolon: a label may have a comma of its own.
  const names = (side: [string, number][]): string => side.map(([label]) => label).join('; ')
  const below = marks.filter(([, v]) => v <= close).sort((x, y) => y[1] - x[1])
  const above = marks.filter(([, v]) => v > close).sort((x, y) => x[1] - y[1])
  if (below.length) s.notes.push(t('Marken unter dem Kurs, nächste zuerst: {order}', { order: names(below) }))
  if (above.length) s.notes.push(t('Marken über dem Kurs, nächste zuerst: {order}', { order: names(above) }))
  // The code says which marks a normal day can reach: SAP.DE (21.12.) called one 10 % away "within a normal day's move".
  const near = marks.filter(([, v]) => Math.abs(v - close) <= range)
  if (Number.isFinite(range))
    s.notes.push(near.length ? t('Marken innerhalb einer durchschnittlichen Tagesspanne (ATR) vom Kurs: {names}', { names: names(near) }) : t('Keine Marke innerhalb einer durchschnittlichen Tagesspanne (ATR) vom Kurs'))

  const volumes = c.slice(-20).map((x) => x.volume)
  const meanVolume = volumes.reduce((a, v) => a + v, 0) / volumes.length
  addFact(s, { label: t('Volumen letzter Tag zum Mittel der letzten 20 Tage'), value: lastOf(volumes) / meanVolume, unit: 'ratio', ...at })

  const hits = currentPatterns(findPatterns(c, c.length - 1), c.length - 1)
  if (hits.length) s.notes.push(t('Kerzenmuster der letzten Tage: {names}', { names: [...new Set(hits.map((h) => PATTERN_NAME[h.id]))].join(', ') }))
  adjustNote(s, d)
}

export function riskSheet(d: Daily, bench: Daily | Gap, rates: Rates | Gap, ev: Events, asOf: number, lang: Lang): FactSheet {
  const s = newSheet('risk', [d.symbol], asOf, lang)
  fillRisk(s, d, bench, rates, ev, asOf)
  // Rates and the index alone are no risk report: without price facts the run fails with the price gap.
  if (!s.facts.length) return s
  fillRates(s, rates)
  fillMarket(s, bench)
  return s
}

/** Look-back windows of fillRisk, in days; the data window check of eventsAsOf uses the same. */
export const INSIDER_DAYS = 90
export const FILING_DAYS = 30

function fillInsider(s: FactSheet, i: SecInsider, date: string): void {
  const put = (label: string, value: number | null, unit: 'count' | 'ratio', reason = '', digits?: number) =>
    value === null ? s.gaps.push({ what: label, reason }) : addFact(s, { label, value, unit, digits, source: INSIDER_SOURCE, date })
  // Four digits for a small sum: two would show a purchase of some ten thousand dollars as 0.01.
  const sum = (label: string, usd: number | null) => put(label, usd === null ? null : usd / 1e6, 'ratio', t('nicht eindeutig zu berechnen'), usd !== null && usd < 100_000 ? 4 : 2)
  put(t('Insider laut SEC: Personen mit Käufen, 90 Tage vor dem Stichtag'), i.buyers, 'count')
  put(t('Insider laut SEC: Personen mit Verkäufen, 90 Tage vor dem Stichtag'), i.sellers, 'count')
  if (i.sellers) put(t('Insider laut SEC: Personen, die nur nach festem Verkaufsplan verkauft haben'), i.planOnly, 'count', t('in den Meldungen nicht eindeutig angegeben'))
  if (i.buyers) sum(t('Insider laut SEC: Kaufsumme (Mio. USD)'), i.bought)
  if (i.sellers) sum(t('Insider laut SEC: Verkaufssumme (Mio. USD)'), i.sold)
  const open = t('kein eindeutiger Tag in diesem Zeitraum')
  if (i.lastBuy) s.notes.push(t('Insider laut SEC: letzter Kauf am {date}', { date: i.lastBuy }))
  else if (i.buyers) s.gaps.push({ what: t('Insider laut SEC: Tag des letzten Kaufs'), reason: open })
  if (i.lastSell) s.notes.push(t('Insider laut SEC: letzter Verkauf am {date}', { date: i.lastSell }))
  else if (i.sellers) s.gaps.push({ what: t('Insider laut SEC: Tag des letzten Verkaufs'), reason: open })
  if (i.program) s.notes.push(t('Automatische Käufe über Mitarbeiterprogramme oder Dividenden sind nicht mitgezählt.'))
  if (i.planBuys) s.notes.push(t('Ein Teil der Insider-Käufe lief nach einem festen Plan.'))
  if (i.holders) s.notes.push(t('Unter den Insidern sind Großaktionäre ohne Amt in der Firma.'))
  if (i.foreign) s.notes.push(t('Bei Auslandsfirmen melden oft nicht alle Insider an die SEC.'))
}

export function fillRisk(s: FactSheet, d: Daily, bench: Daily | Gap, rates: Rates | Gap, ev: Events, asOf: number, o: { twoYears?: boolean } = {}): void {
  const rf = shortRate(rates)
  const series = yearSeries(d)
  const rate = isGap(rf) ? 0 : rf.pct
  const r = riskOf(series, rate)
  if ('error' in r) {
    s.gaps.push({ what: t('Risiko-Kennzahlen {symbol}', { symbol: d.symbol }), reason: reasonOf(r.error) })
    return
  }
  const at = { source: d.source, date: r.to }
  const before = s.facts.length
  const pct = (label: string, value: number | null | undefined) => addFact(s, { label, value, unit: 'pct', ...at })
  const ratio = (label: string, value: number | null | undefined) => addFact(s, { label, value, unit: 'ratio', ...at })
  pct(t('Volatilität 20 Tage (aufs Jahr gerechnet)'), r.volatility_20d_pct)
  // Less than a year of prices: the window is named by its start, never "1 year".
  const { full } = lastYear(d)
  const start = { date: r.from }
  pct(full ? t('Volatilität 1 Jahr (aufs Jahr gerechnet)') : t('Volatilität seit {date} (aufs Jahr gerechnet)', start), r.volatility_pct)
  const dd = r.max_drawdown
  if (dd) {
    pct(full ? t('Größter Rückgang im Jahr') : t('Größter Rückgang seit {date}', start), dd.depth_pct)
    s.notes.push(
      dd.recovered
        ? t('Größter Rückgang vom Hoch am {peak} bis zum Tief am {trough}, wieder erreicht am {back}', { peak: dd.peak, trough: dd.trough, back: dd.recovered })
        : t('Größter Rückgang vom Hoch am {peak} bis zum Tief am {trough}, bis zum Stichtag nicht wieder erreicht', { peak: dd.peak, trough: dd.trough })
    )
  }
  // Both are losses stored as positive sizes; a report may well write them with a minus.
  addFact(s, { label: t('Value at Risk 95 %, 1 Tag (historisch)'), value: r.var_95_1d_pct, unit: 'pct', signless: true, ...at })
  addFact(s, { label: t('Expected Shortfall 95 %, 1 Tag (historisch)'), value: r.shortfall_95_1d_pct, unit: 'pct', signless: true, ...at })
  ratio('Sharpe', r.sharpe)
  ratio('Sortino', r.sortino)
  ratio('Calmar', r.calmar)
  s.notes.push(...notesOf(r.notes))

  // The rate only next to the ratios it went into: alone it would make a sheet without a single price figure.
  if (isGap(rf)) {
    // A whole missing answer is one gap, the "Zinslage" one of fillRates.
    if (!isGap(rates)) s.gaps.push(rf)
    s.notes.push(t('Kennzahlen ohne risikofreien Zins'))
  } else if (s.facts.length > before) addFact(s, { label: t('Risikofreier Zins (3 Monate, pro Jahr)'), value: rf.pct, unit: 'pct', source: rf.source, date: rf.date })

  if (isGap(bench)) s.gaps.push(bench)
  else {
    const rel = relativeOf(series, yearSeries(bench), rate)
    if ('error' in rel) s.gaps.push({ what: t('Beta zu {bench}', { bench: bench.symbol }), reason: reasonOf(rel.error) })
    else {
      ratio(t('Beta zu {bench}', { bench: bench.symbol }), rel.beta)
      ratio(t('Standardfehler des Beta'), rel.beta_se)
      ratio(t('Korrelation zu {bench}', { bench: bench.symbol }), rel.correlation)
      s.notes.push(...notesOf(rel.notes))
    }
  }
  // Only on a full year: a shorter history would give the same window twice.
  if (o.twoYears && full) fillTwoYears(s, d, bench, rate)

  const day = asOfDay(asOf, d.timeZone)
  const since = (days: number) => asOfDay(asOf - days * 86400, d.timeZone)
  if (!isCrypto(d.symbol)) {
    const recent = ev.deals.filter((x) => x.published > since(INSIDER_DAYS) && x.published <= day)
    const evAt = { source: recent[0]?.source ?? ev.source ?? t('Insider'), date: day }
    if (ev.insider) fillInsider(s, ev.insider, day)
    if (ev.insider?.firm) s.notes.push(t('Name laut SEC: {name}', { name: ev.insider.firm }))
    if (!ev.missing?.includes('insider') && (!ev.insider || ev.source === 'BaFin')) {
      addFact(s, { label: t('Insider-Käufe, 90 Tage vor dem Stichtag'), value: recent.filter((x) => x.side === 'buy').length, unit: 'count', ...evAt })
      addFact(s, { label: t('Insider-Verkäufe, 90 Tage vor dem Stichtag'), value: recent.filter((x) => x.side === 'sell').length, unit: 'count', ...evAt })
    }
    const filings = ev.filings.filter((f) => f.date > since(FILING_DAYS) && f.date <= day)
    if (filings.length) addFact(s, { label: t('8-K-Meldungen, 30 Tage vor dem Stichtag'), value: filings.length, unit: 'count', source: 'Finnhub', date: day })
  }
  for (const n of ev.news.map(cleanNews).sort((a, b) => b.time - a.time).slice(0, 5))
    s.notes.push(t('Schlagzeile vom {date} ({source}): „{headline}“', { date: asOfDay(n.time, d.timeZone), source: n.source, headline: n.headline }))
  if (!isCrypto(d.symbol) && !ev.news.length && !ev.missing?.includes('news')) s.notes.push(t('Keine Schlagzeilen in den 30 Tagen vor dem Stichtag'))
  s.gaps.push(...ev.gaps)
  adjustNote(s, d)
}

/** Drawdown, beta and correlation over two years (the rating's longer view); a shorter history is named by its start. */
function fillTwoYears(s: FactSheet, d: Daily, bench: Daily | Gap, rate: number): void {
  const two = lastYears(d, 2)
  const series = toPriceSeries({ ...d, candles: two.candles })
  const r = riskOf(series, rate)
  const what = two.full ? t('Größter Rückgang in zwei Jahren') : t('Größter Rückgang seit {date}', { date: dayOf(d, two.candles[0].time) })
  if ('error' in r) { s.gaps.push({ what, reason: reasonOf(r.error) }); return }
  const at = { source: d.source, date: r.to }
  const start = { date: r.from }
  const dd = r.max_drawdown
  if (dd) {
    addFact(s, { label: two.full ? t('Größter Rückgang in zwei Jahren') : t('Größter Rückgang seit {date}', start), value: dd.depth_pct, unit: 'pct', ...at })
    s.notes.push(
      dd.recovered
        ? t('Größter Rückgang im längeren Fenster vom Hoch am {peak} bis zum Tief am {trough}, wieder erreicht am {back}', { peak: dd.peak, trough: dd.trough, back: dd.recovered })
        : t('Größter Rückgang im längeren Fenster vom Hoch am {peak} bis zum Tief am {trough}, bis zum Stichtag nicht wieder erreicht', { peak: dd.peak, trough: dd.trough })
    )
  }
  if (isGap(bench)) return
  const rel = relativeOf(series, toPriceSeries({ ...bench, candles: lastYears(bench, 2).candles }), rate)
  const b = { bench: bench.symbol, ...start }
  if ('error' in rel) { s.gaps.push({ what: two.full ? t('Beta zu {bench}, zwei Jahre', b) : t('Beta zu {bench} seit {date}', b), reason: reasonOf(rel.error) }); return }
  addFact(s, { label: two.full ? t('Beta zu {bench}, zwei Jahre', b) : t('Beta zu {bench} seit {date}', b), value: rel.beta, unit: 'ratio', ...at })
  addFact(s, { label: two.full ? t('Korrelation zu {bench}, zwei Jahre', b) : t('Korrelation zu {bench} seit {date}', b), value: rel.correlation, unit: 'ratio', ...at })
}

export const WINDOWS: [string, () => string][] = [
  ['1 month', () => t('1 Monat')],
  ['3 months', () => t('3 Monate')],
  ['6 months', () => t('6 Monate')],
  ['1 year', () => t('1 Jahr')]
]

/** Returns side by side in several currencies: said, not converted. */
export function currencyNote(s: FactSheet, items: Daily[]): void {
  if (new Set(items.filter((d) => d.currency).map((d) => priceUnit(d.currency).cur)).size > 1)
    s.notes.push(t('Kursveränderungen in der jeweiligen Börsenwährung, ohne Umrechnung'))
}

export function compareSheet(items: (Daily | Gap)[], bench: Daily | Gap, asOf: number, lang: Lang): FactSheet {
  const usable = items.filter((x): x is Daily => !isGap(x))
  const s = newSheet('compare', usable.map((x) => x.symbol), asOf, lang)
  s.gaps.push(...items.filter(isGap))
  if (usable.length < 2) {
    s.gaps.push({ what: t('Wertvergleich'), reason: t('Es braucht mindestens zwei Werte mit Kursen') })
    return s
  }
  const series = usable.map(yearSeries)
  const returns = new Map<string, number>() // `${symbol} ${window | volatility | drawdown}` → figure in %
  usable.forEach((d, k) => {
    const r = riskOf(series[k])
    if ('error' in r) {
      s.gaps.push({ what: d.symbol, reason: reasonOf(r.error) })
      return
    }
    const at = { source: d.source, date: r.to }
    for (const [key, label] of WINDOWS) {
      const w = r.windows.find((x) => x.window === key)
      const f = addFact(s, { label: t('{symbol}: Rendite {window}', { symbol: d.symbol, window: label() }), value: w?.return_pct, unit: 'pct', needsDirection: true, ...at })
      if (f) returns.set(`${d.symbol} ${key}`, f.value)
    }
    // A young listing has less than a year: its figures are named by their start and stay out of the rankings.
    const full = lastYear(d).full
    const since = { symbol: d.symbol, date: r.from }
    const vol = addFact(s, { label: full ? t('{symbol}: Volatilität 1 Jahr', since) : t('{symbol}: Volatilität seit {date}', since), value: r.volatility_pct, unit: 'pct', ...at })
    if (vol && full) returns.set(`${d.symbol} volatility`, vol.value)
    // No drawdown at all (the price never fell below a peak) is a real 0.
    const dd = addFact(s, { label: full ? t('{symbol}: größter Rückgang', since) : t('{symbol}: größter Rückgang seit {date}', since), value: r.max_drawdown?.depth_pct ?? 0, unit: 'pct', ...at })
    if (dd && full) returns.set(`${d.symbol} drawdown`, dd.value)
    // The index is the first value's market: a value of another market has no beta to it (SAP.DE against SPY).
    if (!isGap(bench) && d.symbol !== bench.symbol) {
      const what = t('{symbol}: Beta zu {bench}', { symbol: d.symbol, bench: bench.symbol })
      const rel = benchmarkFor(d.symbol) === bench.symbol ? relativeOf(series[k], yearSeries(bench)) : { error: t('Anderer Markt als {bench}', { bench: bench.symbol }) }
      if ('error' in rel) s.gaps.push({ what, reason: reasonOf(rel.error) })
      else addFact(s, { label: what, value: rel.beta, unit: 'ratio', ...at })
    }
  })
  if (isGap(bench)) s.gaps.push(bench)
  // Rankings come from code: models get the order wrong, above all when every figure is negative.
  const rank = (key: string, text: (order: string) => string, lowFirst = false) => {
    const known = usable.filter((d) => returns.has(`${d.symbol} ${key}`))
    if (known.length < 2) return
    const of = (d: Daily) => returns.get(`${d.symbol} ${key}`)!
    known.sort((a, b) => (lowFirst ? of(a) - of(b) : of(b) - of(a)))
    const without = usable.filter((d) => !known.includes(d)).map((d) => d.symbol)
    s.notes.push(text(known.map((d) => d.symbol).join(', ')) + (without.length ? t('; ohne vergleichbaren Wert: {symbols}', { symbols: without.join(', ') }) : ''))
  }
  for (const [key, label] of WINDOWS) rank(key, (order) => t('Reihenfolge nach Rendite {window}, höchste zuerst: {order}', { window: label(), order }))
  // Drawdowns are negative: the highest is the smallest fall.
  rank('drawdown', (order) => t('Reihenfolge nach größtem Rückgang, geringster Rückgang zuerst: {order}', { order }))
  rank('volatility', (order) => t('Reihenfolge nach Volatilität 1 Jahr, niedrigste zuerst: {order}', { order }), true)
  if (new Set(usable.map((d) => (isCrypto(d.symbol) ? 'crypto' : (d.timeZone ?? 'UTC')))).size > 1)
    s.notes.push(t('Die Werte handeln zu verschiedenen Tageszeiten: die Korrelation der Tagesrenditen unterschätzt ihren Zusammenhang'))
  currencyNote(s, usable)
  const corr = correlate(series, 'returns')
  if ('error' in corr) s.gaps.push({ what: t('Korrelation'), reason: reasonOf(corr.error) })
  else
    for (let i = 0; i < usable.length; i++)
      for (let j = i + 1; j < usable.length; j++)
        addFact(s, {
          label: t('Korrelation der Tagesrenditen {a} / {b}', { a: usable[i].symbol, b: usable[j].symbol }),
          value: corr.matrix[i][j],
          unit: 'ratio',
          source: usable[i].source,
          date: corr.to ?? asOfDay(asOf)
        })
  for (const d of usable) adjustNote(s, d)
  dedupeNotes(s)
  return s
}
