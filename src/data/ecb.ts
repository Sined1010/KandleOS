import type { Gap } from '../shared/analysis/asof.ts'
import { priceUnit } from '../shared/analysis/marketCap.ts'
import { t } from '../shared/i18n.ts'
import { http } from './http.ts'
import { secUserAgent } from './sec/client.ts'
import type { Curve } from '../shared/analysis/rateCurrency.ts'
import { cachedRows, fieldsOf, isCurve, isDayText, isNum, lastNoon, monthsBack, nyDay, shift, type RateOpts } from './rateBase.ts'

const BASE = 'https://data-api.ecb.europa.eu/service/data/'
const WINDOW_DAYS = 14
const MAX_AGE_DAYS = 7

const dayMs = (d: string) => Date.parse(`${d}T00:00:00Z`)
/** A real calendar day: 2025-13-45 and 2025-02-30 have the shape but are none. */
const isDay = (d: string) => /^\d{4}-\d{2}-\d{2}$/.test(d) && Number.isFinite(dayMs(d)) && shift(d, 0) === d

/** Rows of an ECB csvdata answer as header-name → value; only the leading columns are read (the trailing TITLE columns hold quoted commas). */
function csvRows(text: string): Record<string, string>[] {
  const [head, ...lines] = text.trim().split(/\r?\n/)
  const cols = (head ?? '').split(',')
  return lines.filter(Boolean).map((l) => {
    const cells = l.split(',')
    return Object.fromEntries(cols.slice(0, 12).map((c, i) => [c, cells[i] ?? '']))
  })
}

/** Last value on or before `day`, no older than the age limit; null when the range holds none (an empty body included). */
function lastUpTo(rows: { date: string; v: number }[], day: string): { date: string; v: number } | null {
  const hit = rows.filter((r) => r.date <= day && Number.isFinite(r.v) && r.v > 0).sort((a, b) => a.date.localeCompare(b.date)).pop()
  return hit && dayMs(day) - dayMs(hit.date) <= MAX_AGE_DAYS * 86_400_000 ? hit : null
}

/** Rows of one call; null = nothing in the range (HTTP 200 with an empty body, or 404 for an unknown series). */
async function fetchCsv(path: string, start: string, end: string, version: string): Promise<Record<string, string>[] | null> {
  const res = await http(`${BASE}${path}?startPeriod=${start}&endPeriod=${end}&format=csvdata`, {
    headers: { 'User-Agent': secUserAgent(version) },
    timeoutMs: 30_000
  })
  if (res.status === 404) return null
  if (!res.ok) throw new Error(`ECB HTTP ${res.status}`)
  const rows = csvRows(await res.text())
  return rows.length ? rows : null
}

/** Units of `to` per 1 `from`, crossed over EUR, from the last ECB reference rate up to `day`. */
export async function ecbFx(from: string, to: string, day: string, version: string): Promise<{ rate: number; date: string } | Gap> {
  const what = t('Wechselkurs')
  try {
    const a = priceUnit(from)
    const b = priceUnit(to)
    if (!/^[A-Z]{3}$/.test(a.cur) || !/^[A-Z]{3}$/.test(b.cur) || !isDay(day)) return { what, reason: t('Kein Kurs') }
    if (a.cur === b.cur) return { rate: b.div / a.div, date: day }
    const curs = [a.cur, b.cur].filter((c) => c !== 'EUR')
    const rows = await fetchCsv(`EXR/D.${curs.join('+')}.EUR.SP00.A`, shift(day, -WINDOW_DAYS), day, version)
    if (!rows) return { what, reason: t('Kein Kurs') }
    const per = (cur: string) => (cur === 'EUR' ? { date: day, v: 1 } : lastUpTo(rows.filter((r) => r.CURRENCY === cur).map((r) => ({ date: r.TIME_PERIOD, v: Number(r.OBS_VALUE) })), day))
    const [x, y] = [per(a.cur), per(b.cur)]
    if (!x || !y) return { what, reason: t('Kein Kurs') }
    // The older of the two dates is the one the rate is only as fresh as.
    return { rate: (y.v / x.v) * (b.div / a.div), date: x.date < y.date ? x.date : y.date }
  } catch {
    return { what, reason: t('Quelle hat nicht geantwortet') }
  }
}

/**
 * One ECB series cached per month of the cut-off `day`, fetched up to the month's end or today. Kept for good once saved after
 * the month ended; otherwise until the next 12:00 New York, when a new curve row counts.
 */
function cachedMonth<T>(name: string, day: string, o: RateOpts, isRow: (v: unknown) => v is T, load: (first: string, end: string) => Promise<T[]>): Promise<T[]> {
  const month = day.slice(0, 7)
  const first = `${month}-01`
  const last = shift(monthsBack(first, -1), -1)
  const today = nyDay(o.now())
  const fresh = (savedAt: number) => nyDay(savedAt).slice(0, 7) > month || savedAt > lastNoon(o.now())
  return cachedRows(`ecb-${name}-${month}`, o, fresh, isRow, () => load(first, today < last ? today : last))
}
const isPct = (v: unknown, key: 'day' | 'month') => {
  const r = fieldsOf(v)
  return isNum(r.pct) && (key === 'day' ? isDayText(r.day) : typeof r.month === 'string' && /^\d{4}-\d{2}$/.test(r.month))
}
const isMonthPct = (v: unknown): v is { month: string; pct: number } => isPct(v, 'month')
const isDayPct = (v: unknown): v is { day: string; pct: number } => isPct(v, 'day')

/** A value cell; null for an empty or non-numeric one (0 and negative are real values). */
const num = (v: string | undefined) => (v?.trim() ? (Number.isFinite(Number(v)) ? Number(v) : null) : null)

/** Euro-area yield curve (3 months, 2 and 10 years, AAA) from 13 months before the cut-off month up to `day`, one request for all three tenors. */
export function ecbCurve(day: string, o: RateOpts): Promise<Curve[]> {
  const rows = cachedMonth('curve', day, o, isCurve, async (first, end) => {
    const rows = (await fetchCsv('YC/B.U2.EUR.4F.G_N_A.SV_C_YM.SR_3M+SR_2Y+SR_10Y', monthsBack(first, 13), end, o.version)) ?? []
    const by = new Map<string, Curve>()
    for (const r of rows) {
      const k = { SR_3M: 'm3', SR_2Y: 'y2', SR_10Y: 'y10' }[r.DATA_TYPE_FM] as 'm3' | 'y2' | 'y10' | undefined
      if (!k || !/^\d{4}-\d{2}-\d{2}$/.test(r.TIME_PERIOD)) continue
      const c = by.get(r.TIME_PERIOD) ?? { day: r.TIME_PERIOD, m3: null, y2: null, y10: null }
      c[k] = num(r.OBS_VALUE)
      by.set(c.day, c)
    }
    return [...by.values()].sort((a, b) => a.day.localeCompare(b.day))
  })
  // The month file may hold days after the cut-off.
  return rows.then((r) => r.filter((c) => c.day <= day))
}

/** Euro-area inflation (HICP, percent against the year before) of the last months up to `day`. */
export function ecbHicp(day: string, o: RateOpts): Promise<{ month: string; pct: number }[]> {
  return cachedMonth('hicp', day, o, isMonthPct, async (first) => {
    const rows = (await fetchCsv('HICP/M.U2.N.000000.4D0.ANR', monthsBack(first, 4).slice(0, 7), first.slice(0, 7), o.version)) ?? []
    return rows.flatMap((r) => {
      const pct = num(r.OBS_VALUE)
      return pct === null || !/^\d{4}-\d{2}$/.test(r.TIME_PERIOD) ? [] : [{ month: r.TIME_PERIOD, pct }]
    })
  })
}

/** ECB deposit facility rate from 14 days before the cut-off month up to `day`. */
export function ecbDeposit(day: string, o: RateOpts): Promise<{ day: string; pct: number }[]> {
  const rows = cachedMonth('deposit', day, o, isDayPct, async (first, end) => {
    const rows = (await fetchCsv('FM/D.U2.EUR.4F.KR.DFR.LEV', shift(first, -WINDOW_DAYS), end, o.version)) ?? []
    return rows.flatMap((r) => {
      const pct = num(r.OBS_VALUE)
      return pct === null || !isDay(r.TIME_PERIOD) ? [] : [{ day: r.TIME_PERIOD, pct }]
    })
  })
  return rows.then((r) => r.filter((x) => x.day <= day))
}
