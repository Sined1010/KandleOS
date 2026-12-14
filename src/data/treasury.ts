import { asOfDay, type Gap } from '../shared/analysis/asof.ts'
import { t } from '../shared/i18n.ts'
import { http } from './http.ts'
import { secUserAgent } from './sec/client.ts'

const BASE = 'https://home.treasury.gov/resource-center/data-chart-center/interest-rates/pages/xml?data=daily_treasury_yield_curve&field_tdr_date_value_month='

/** All (day, 10-year yield) pairs of a month's XML; entries without both fields are skipped. */
function rows(xml: string): { day: string; pct: number }[] {
  const out: { day: string; pct: number }[] = []
  for (const block of xml.match(/<m:properties>[\s\S]*?<\/m:properties>/g) ?? []) {
    const day = /<d:NEW_DATE[^>]*>(\d{4}-\d{2}-\d{2})/.exec(block)?.[1]
    // An empty field (self-closing null element, then whitespace) must never read as 0 %.
    const v = /<d:BC_10YEAR[^>]*>([^<]+)</.exec(block)?.[1]?.trim()
    const pct = Number(v)
    if (day && v && Number.isFinite(pct) && pct > 0) out.push({ day, pct })
  }
  return out
}

/** US 10-year Treasury yield (percent a year) of the last trading day up to the cut-off, from the Treasury's open XML; `version`: the app's, for the User-Agent. */
export async function tenYear(asOf: number, version: string): Promise<{ pct: number; date: string } | Gap> {
  const what = t('Zins 10 Jahre')
  try {
    const day = asOfDay(asOf, 'America/New_York')
    let [y, m] = day.split('-').map(Number)
    let seen = 0
    // The month before is only asked when this one has nothing up to the day (cut-off before its first trading day).
    for (let i = 0; i < 2; i++) {
      const res = await http(BASE + `${y}${String(m).padStart(2, '0')}`, {
        headers: { 'User-Agent': secUserAgent(version) },
        timeoutMs: 15_000
      })
      if (!res.ok) throw new Error(`Treasury HTTP ${res.status}`)
      const found = rows(await res.text())
      seen += found.length
      const hit = found.filter((r) => r.day <= day).sort((a, b) => a.day.localeCompare(b.day)).pop()
      if (hit) return { pct: hit.pct, date: hit.day }
      if (m === 1) [y, m] = [y - 1, 12]
      else m--
    }
    return { what, reason: seen ? t('Kein Wert bis zum Stichtag') : t('Quelle hat nicht geantwortet') }
  } catch {
    // The raw error is untranslated and may carry a status code or a local path.
    return { what, reason: t('Quelle hat nicht geantwortet') }
  }
}
