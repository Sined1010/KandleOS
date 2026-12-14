import { asOfDay, type Gap } from '../shared/analysis/asof.ts'
import { priceUnit } from '../shared/analysis/marketCap.ts'
import { t } from '../shared/i18n.ts'
import { http } from './http.ts'
import { secUserAgent } from './sec/client.ts'
import { tenYear } from './treasury.ts'

const BASE = 'https://data-api.ecb.europa.eu/service/data/'
const WINDOW_DAYS = 14
const MAX_AGE_DAYS = 7

const dayMs = (d: string) => Date.parse(`${d}T00:00:00Z`)
const shift = (d: string, days: number) => new Date(dayMs(d) + days * 86_400_000).toISOString().slice(0, 10)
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

/** Last value on or before `day`, no older than the age limit; null when the range holds none (an empty body included). `signed`: a yield, which may be zero or negative. */
function lastUpTo(rows: { date: string; v: number }[], day: string, signed = false): { date: string; v: number } | null {
  const hit = rows.filter((r) => r.date <= day && Number.isFinite(r.v) && (signed || r.v > 0)).sort((a, b) => a.date.localeCompare(b.date)).pop()
  return hit && dayMs(day) - dayMs(hit.date) <= MAX_AGE_DAYS * 86_400_000 ? hit : null
}

/** Rows of one call; null = nothing in the range (HTTP 200 with an empty body, or 404 for an unknown series). */
async function fetchCsv(path: string, day: string, version: string): Promise<Record<string, string>[] | null> {
  const res = await http(`${BASE}${path}?startPeriod=${shift(day, -WINDOW_DAYS)}&endPeriod=${day}&format=csvdata`, {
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
    const rows = await fetchCsv(`EXR/D.${curs.join('+')}.EUR.SP00.A`, day, version)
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

/** Euro 10-year yield (percent a year, AAA curve) of the last day before the cut-off day. */
export async function euroTenYear(asOf: number, version: string): Promise<{ pct: number; date: string } | Gap> {
  const what = t('Zins 10 Jahre')
  try {
    const day = asOfDay(asOf, 'America/New_York')
    const rows = await fetchCsv('YC/B.U2.EUR.4F.G_N_A.SV_C_YM.SR_10Y', day, version)
    // Strictly before the cut-off day: the curve of day T is published on T+1, so a value dated on the day was not known yet.
    const hit = rows && lastUpTo(rows.filter((r) => r.TIME_PERIOD < day).map((r) => ({ date: r.TIME_PERIOD, v: r.OBS_VALUE?.trim() ? Number(r.OBS_VALUE) : NaN })), day, true)
    return hit ? { pct: hit.v, date: hit.date } : { what, reason: t('Kein Wert bis zum Stichtag') }
  } catch {
    return { what, reason: t('Quelle hat nicht geantwortet') }
  }
}

/** The discount rate for a reporting currency: US Treasury for USD, ECB for EUR, otherwise a gap. */
export function tenYearFor(asOf: number, currency: string, version: string): Promise<{ pct: number; date: string } | Gap> {
  if (currency === 'USD') return tenYear(asOf, version)
  if (currency === 'EUR') return euroTenYear(asOf, version)
  return Promise.resolve({ what: t('Zins 10 Jahre'), reason: t('Zins für {currency} nicht verfügbar', { currency }) })
}
