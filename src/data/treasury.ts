import { http } from './http.ts'
import { secUserAgent } from './sec/client.ts'
import type { Curve } from '../shared/analysis/rateCurrency.ts'
import { cachedRows, fieldsOf, isCurve, isDayText, isNum, nyDay, type RateOpts } from './rateBase.ts'

/** A field of one entry; null when missing, empty or not a number. 0 and negative are real values. */
function field(block: string, name: string): number | null {
  // An empty field (self-closing null element, then whitespace) must never read as 0 %.
  const v = new RegExp(`<d:${name}[^>]{0,200}>([^<]{0,100})<`).exec(block)?.[1]?.trim()
  if (!v) return null
  const n = Number(v)
  return Number.isFinite(n) ? n : null
}

/** By indexOf, not a pattern: that searches to the end again for each entry without one. */
function blocks(xml: string): { day: string; block: string }[] {
  const out: { day: string; block: string }[] = []
  for (let at = xml.indexOf('<m:properties>'); at >= 0; at = xml.indexOf('<m:properties>', at)) {
    const end = xml.indexOf('</m:properties>', at)
    if (end < 0) break
    const block = xml.slice(at, end)
    const day = /<d:NEW_DATE[^>]{0,200}>(\d{4}-\d{2}-\d{2})/.exec(block)?.[1]
    if (day) out.push({ day, block })
    at = end
  }
  return out
}

export type RealRow = { day: string; y10: number }
const isReal = (v: unknown): v is RealRow => isDayText(fieldsOf(v).day) && isNum(fieldsOf(v).y10)

const YEAR_URL = 'https://home.treasury.gov/resource-center/data-chart-center/interest-rates/pages/xml?data='

/** One year file of the nominal or real curve; an empty file gives [] (not cached); throws on HTTP errors or an unreadable answer. */
export function treasuryYear(year: number, kind: 'nominal', o: RateOpts): Promise<Curve[]>
export function treasuryYear(year: number, kind: 'real', o: RateOpts): Promise<RealRow[]>
export function treasuryYear(year: number, kind: 'nominal' | 'real', o: RateOpts): Promise<(Curve | RealRow)[]> {
  // Permanent only when saved after the year ended; otherwise only on the New York day it was saved (a row counts from the next day).
  const fresh = (savedAt: number) => Number(nyDay(savedAt).slice(0, 4)) > year || nyDay(savedAt) === nyDay(o.now())
  return cachedRows<Curve | RealRow>(`treasury-${kind}-${year}`, o, fresh, kind === 'nominal' ? isCurve : isReal, async () => {
    const data = kind === 'nominal' ? 'daily_treasury_yield_curve' : 'daily_treasury_real_yield_curve'
    const res = await http(`${YEAR_URL}${data}&field_tdr_date_value=${year}`, {
      headers: { 'User-Agent': secUserAgent(o.version) },
      timeoutMs: 30_000
    })
    if (!res.ok) throw new Error(`Treasury HTTP ${res.status}`)
    const xml = await res.text()
    if (!xml.includes('<feed')) throw new Error('Treasury answer unreadable')
    return kind === 'nominal'
      ? blocks(xml).map(({ day, block }) => ({ day, m3: field(block, 'BC_3MONTH'), y2: field(block, 'BC_2YEAR'), y10: field(block, 'BC_10YEAR') }))
      : blocks(xml).flatMap(({ day, block }) => {
          const y10 = field(block, 'TC_10YEAR')
          return y10 === null ? [] : [{ day, y10 }]
        })
  })
}
