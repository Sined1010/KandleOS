// The interest-rate situation at the cut-off: one fetch set per currency (Treasury year files, or the ECB curve, HICP
// and deposit rate), cached, read for the fact sheet and for the discount rate. Only what was published at the cut-off
// (New York time): a Treasury row of day D from day D+1 on (it comes out the evening of D); an ECB curve row of day D
// from 12:00 on the next TARGET business day after D (the ECB publishes only on those); the ECB deposit rate up to the
// cut-off day; HICP month M from the 20th of month M+1.
import { asOfDay, isGap, type Gap } from '../shared/analysis/asof.ts'
import type { Curve, Point, Rates } from '../shared/analysis/rateCurrency.ts'
import { easter, wall, weekday } from '../shared/calendar.ts'
import { t } from '../shared/i18n.ts'
import { http } from './http.ts'
import { ecbCurve, ecbDeposit, ecbHicp } from './ecb.ts'
import { monthsBack, shift, type RateOpts } from './rateBase.ts'
import { treasuryYear, type RealRow } from './treasury.ts'

const DAY_MS = 86_400_000

/** The newest row on or before `day`, at most `maxDays` older; the rows may come in any order. */
function lastUpTo<T extends { day: string }>(rows: T[], day: string, maxDays = Infinity): T | null {
  let hit: T | null = null
  for (const r of rows) if (r.day <= day && (!hit || r.day > hit.day)) hit = r
  return hit && (Date.parse(day) - Date.parse(hit.day)) / DAY_MS <= maxDays ? hit : null
}

const down = (what: string): Gap => ({ what, reason: t('Quelle hat nicht geantwortet') })
const none = (what: string): Gap => ({ what, reason: t('Kein Wert bis zum Stichtag') })
/** A side source never throws through: null = it did not answer. */
const settled = <T>(p: Promise<T>): Promise<T | null> => p.catch(() => null)
const years = (...days: string[]) => [...new Set(days.map((d) => Number(d.slice(0, 4))))]

/** 10-year nominal minus 10-year real yield on the last day up to `day` that has both. */
function expected(nominal: Curve[], real: RealRow[] | null, day: string): Rates['inflation'] {
  const what = t('Inflationserwartung 10 Jahre (Markt)')
  if (!real) return down(what)
  const y10 = new Map(nominal.map((c) => [c.day, c.y10]))
  const both = real.flatMap((r) => {
    const n = y10.get(r.day)
    return n === null || n === undefined ? [] : [{ day: r.day, pct: Math.round((n - r.y10) * 100) / 100 }]
  })
  const hit = lastUpTo(both, day)
  return hit ? { pct: hit.pct, date: hit.day, kind: 'expected', source: 'US Treasury' } : none(what)
}

/** The newest HICP month already published at `day`: month M counts from the 20th of month M+1. */
function reported(hicp: { month: string; pct: number }[] | null, day: string): Rates['inflation'] {
  const what = t('Inflation Euroraum (gegenüber Vorjahr)')
  if (!hicp) return down(what)
  const hit = lastUpTo(hicp.map((h) => ({ ...h, day: `${monthsBack(`${h.month}-01`, -1).slice(0, 7)}-20` })), day)
  return hit ? { pct: hit.pct, date: hit.month, kind: 'reported', source: 'EZB' } : none(what)
}

function depositAt(rows: { day: string; pct: number }[] | null, day: string): Point | Gap {
  const what = t('EZB-Einlagesatz')
  if (!rows) return down(what)
  const hit = lastUpTo(rows, day, 14)
  return hit ? { pct: hit.pct, date: hit.day } : none(what)
}

/** US CPI change over a year as published by `day` (ALFRED real-time period = that day); the key is never cached or put in a message. */
async function fredReported(day: string, key: string): Promise<Point & { source: 'FRED' } | Gap> {
  const what = t('Inflation USA (gegenüber Vorjahr, damaliger Stand)')
  // The day before: CPI comes out 08:30 New York, and FRED refuses a real-time period in the future.
  const vintage = shift(day, -1)
  try {
    const url = `https://api.stlouisfed.org/fred/series/observations?series_id=CPIAUCSL&units=pc1&realtime_start=${vintage}&realtime_end=${vintage}&observation_end=${vintage}&sort_order=desc&limit=3&file_type=json&api_key=${encodeURIComponent(key)}`
    const res = await http(url, { timeoutMs: 30_000 })
    // The key itself was refused: the user should look at the key, not wait for an outage to end.
    if (res.status === 400 || res.status === 401 || res.status === 403) return { what, reason: t('FRED-Schlüssel abgelehnt') }
    if (!res.ok) return down(what)
    const list = ((await res.json()) as { observations?: unknown })?.observations
    if (!Array.isArray(list)) return down(what)
    let best: (Point & { source: 'FRED' }) | null = null
    let bestDate = ''
    // The newest month by its date, not by the order of the answer.
    for (const ob of list) {
      const [date, v, from, to] = [ob?.date, ob?.value, ob?.realtime_start, ob?.realtime_end]
      const pct = typeof v === 'string' && v.trim() !== '' && v !== '.' ? Number(v) : NaN
      // Only a value FRED had as of the vintage day; anything else would be today's revised figure.
      const asPublished = typeof from === 'string' && typeof to === 'string' && from <= vintage && vintage <= to
      if (asPublished && typeof date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(date) && date <= vintage && Number.isFinite(pct) && date > bestDate) {
        bestDate = date
        best = { pct, date: date.slice(0, 7), source: 'FRED' }
      }
    }
    return best ?? none(what)
  } catch {
    return down(what)
  }
}

/** A TARGET business day: Monday to Friday except New Year's Day, Good Friday, Easter Monday, 1 May, 25 and 26 December. */
function isTargetDay(d: string): boolean {
  const [em, ed] = easter(Number(d.slice(0, 4)))
  const sunday = `${d.slice(0, 4)}-${String(em).padStart(2, '0')}-${String(ed).padStart(2, '0')}`
  const wd = weekday(d)
  return wd !== 0 && wd !== 6 && !['01-01', '05-01', '12-25', '12-26'].includes(d.slice(5)) && d !== shift(sunday, -2) && d !== shift(sunday, 1)
}

/** The newest curve day already published at the cut-off (see the rules at the top). */
function lastPublished(asOf: number, usd: boolean): string {
  const ny = wall(asOf, 'America/New_York')
  if (usd) return shift(ny.date, -1)
  // ECB: row D counts once a TARGET day after D has reached 12:00; so D is the day before the newest such TARGET day.
  let pub = ny.sec >= 12 * 3600 ? ny.date : shift(ny.date, -1)
  while (!isTargetDay(pub)) pub = shift(pub, -1)
  return shift(pub, -1)
}

/** The newest value of one tenor up to `day`, at most 7 days old; a day without that field falls back to the day before, never to 0 %. */
function levelOf(rows: Curve[], k: 'm3' | 'y2' | 'y10', day: string): Point | null {
  const hit = lastUpTo(rows.flatMap((c) => (c[k] === null ? [] : [{ day: c.day, pct: c[k] }])), day, 7)
  return hit && { pct: hit.pct, date: hit.day }
}

/** Curve rows published at the cut-off, each with at least one tenor; only the curve decides whether the whole answer is a gap. */
async function curveRows(asOf: number, day: string, usd: boolean, o: RateOpts): Promise<Curve[] | Gap> {
  let curve: Curve[]
  try {
    curve = usd
      ? // Early January the running year's file is empty: the year before fills the gap.
        (await Promise.all(years(day, shift(monthsBack(day, 3), -7), shift(monthsBack(day, 12), -7)).map((y) => treasuryYear(y, 'nominal', o)))).flat()
      : await ecbCurve(day, o)
  } catch {
    // The raw error is untranslated and may carry a status code or a local path.
    return down(t('Zinslage'))
  }
  const known = lastPublished(asOf, usd)
  return curve.filter((c) => c.day <= known && (c.m3 !== null || c.y2 !== null || c.y10 !== null))
}

/** Rates of USD (US Treasury) or EUR (ECB) at the cut-off; `now` at most 7 days before it, else the whole answer is a gap. */
export async function ratesFor(asOf: number, currency: 'USD' | 'EUR', o: RateOpts): Promise<Rates | Gap> {
  const day = asOfDay(asOf, 'America/New_York')
  const usd = currency === 'USD'
  const real = usd ? settled(Promise.all(years(day, shift(day, -7)).map((y) => treasuryYear(y, 'real', o))).then((r) => r.flat())) : null
  // No key option at all (the phone): no FRED part, as the user cannot add a key there.
  const fred = usd && o.fredKey !== undefined ? (o.fredKey ? fredReported(day, o.fredKey) : { what: t('Inflation USA (gegenüber Vorjahr, damaliger Stand)'), reason: t('Nur mit FRED-Schlüssel') }) : null
  const hicp = usd ? null : settled(ecbHicp(day, o))
  const deposit = usd ? null : settled(ecbDeposit(day, o))
  const rows = await curveRows(asOf, day, usd, o)
  if (isGap(rows)) return rows
  const now = lastUpTo(rows, day, 7)
  if (!now) return none(t('Zinslage'))
  const levels = { m3: levelOf(rows, 'm3', day), y2: levelOf(rows, 'y2', day), y10: levelOf(rows, 'y10', day) }
  const marks = { now, levels, ago3m: lastUpTo(rows, monthsBack(day, 3), 7), ago12m: lastUpTo(rows, monthsBack(day, 12), 7) }
  return usd
    ? { currency, source: 'US Treasury', ...marks, inflation: expected(rows, await real, day), deposit: null, ...(fred ? { reported: await fred } : {}) }
    : { currency, source: 'EZB', ...marks, inflation: reported(await hicp, day), deposit: depositAt(await deposit, day) }
}

/** The discount rate for a reporting currency: the newest 10-year yield of the same curve, at most 7 days old; otherwise a gap. */
export async function tenYearFor(asOf: number, currency: string, o: RateOpts): Promise<Point | Gap> {
  const what = t('Zins 10 Jahre')
  if (currency !== 'USD' && currency !== 'EUR') return { what, reason: t('Zins für {currency} nicht verfügbar', { currency }) }
  const day = asOfDay(asOf, 'America/New_York')
  const rows = await curveRows(asOf, day, currency === 'USD', o)
  if (isGap(rows)) return { what, reason: rows.reason }
  return levelOf(rows, 'y10', day) ?? none(what)
}
