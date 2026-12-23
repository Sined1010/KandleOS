import { test, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import { fetchHttp, setHttp, type Http } from './http.ts'
import { setLang } from '../shared/i18n.ts'
import { isGap } from '../shared/analysis/asof.ts'
import type { Rates } from '../shared/analysis/rateCurrency.ts'
import { ratesFor, tenYearFor } from './rates.ts'
import { riskOf } from '../shared/compute/risk.ts'
import { riskSheet, yearSeries } from '../shared/analysis/methods.ts'
import { shortRate } from '../shared/analysis/rates.ts'
import type { Daily } from '../shared/analysis/asof.ts'

setLang('de')
afterEach(() => setHttp(fetchHttp))

const reply = (body: string, status = 200) => ({ status, ok: status < 300, json: async () => ({}), text: async () => body, setCookies: [] })
const nom = (d: string, m3: string, y2: string, y10: string) =>
  `<entry><content><m:properties><d:NEW_DATE m:type="Edm.DateTime">${d}T00:00:00</d:NEW_DATE><d:BC_3MONTH m:type="Edm.Double">${m3}</d:BC_3MONTH><d:BC_2YEAR m:type="Edm.Double">${y2}</d:BC_2YEAR><d:BC_10YEAR m:type="Edm.Double">${y10}</d:BC_10YEAR></m:properties></content></entry>`
const real = (d: string, v: string) =>
  `<entry><content><m:properties><d:NEW_DATE m:type="Edm.DateTime">${d}T00:00:00</d:NEW_DATE><d:TC_10YEAR m:type="Edm.Double">${v}</d:TC_10YEAR></m:properties></content></entry>`
const CV_HEAD = 'KEY,FREQ,REF_AREA,CURRENCY,PROVIDER_FM,INSTRUMENT_FM,PROVIDER_FM_ID,DATA_TYPE_FM,TIME_PERIOD,OBS_VALUE,OBS_STATUS,OBS_CONF'
const cv = (ten: string, d: string, v: string) => `YC.B.U2.EUR.4F.G_N_A.SV_C_YM.SR_${ten},B,U2,EUR,4F,G_N_A,SV_C_YM,SR_${ten},${d},${v},A,F`
const curve = (d: string, m3: string, y2: string, y10: string) => [cv('3M', d, m3), cv('2Y', d, y2), cv('10Y', d, y10)]
const HP_HEAD = 'KEY,FREQ,REF_AREA,ADJUSTMENT,ICP_ITEM,DATA_PROVIDER,ICP_SUFFIX,TIME_PERIOD,OBS_VALUE,EMBARGO_TIME,COMMENT_OBS,PRE_BREAK_VALUE'
const hp = (m: string, v: string) => `HICP.M.U2.N.000000.4D0.ANR,M,U2,N,000000,4D0,ANR,${m},${v},,,`
const DP_HEAD = 'KEY,FREQ,REF_AREA,CURRENCY,PROVIDER_FM,INSTRUMENT_FM,PROVIDER_FM_ID,DATA_TYPE_FM,TIME_PERIOD,OBS_VALUE'
const dp = (d: string, v: string) => `FM.D.U2.EUR.4F.KR.DFR.LEV,D,U2,EUR,4F,KR,DFR,LEV,${d},${v}`

/** Year files (`nominal-2024`, `real-2024`) as entry lists, ECB series (`curve`, `hicp`, `deposit`) as rows; a number is an HTTP status. Unlisted: an empty answer. */
type Files = Record<string, string[] | number>
const HEADS: Record<string, string> = { curve: CV_HEAD, hicp: HP_HEAD, deposit: DP_HEAD }
function source(files: Files, log: { url: string; agent: string }[] = []): Http {
  return async (url, init) => {
    log.push({ url, agent: init.headers?.['User-Agent'] ?? '' })
    const y = /data=daily_treasury_(real_)?yield_curve&field_tdr_date_value=(\d{4})$/.exec(url)
    const key = y ? `${y[1] ? 'real' : 'nominal'}-${y[2]}` : url.includes('/YC/') ? 'curve' : url.includes('/HICP/') ? 'hicp' : url.includes('/FM/') ? 'deposit' : assert.fail(url)
    const f = files[key]
    if (typeof f === 'number') return reply('x', f)
    if (y) return reply(`<feed>${(f ?? []).join('')}</feed>`)
    return reply(f ? [HEADS[key], ...f].join('\n') : '')
  }
}
// The clock stands after every cut-off below: a cut-off is never in the future.
const NOW = Date.UTC(2027, 1, 1)
const mem = () => {
  const m = new Map<string, { savedAt: number; body: string }>()
  return { cache: { read: async (k: string) => m.get(k) ?? null, write: async (k: string, body: string) => void m.set(k, { savedAt: NOW, body }) }, now: () => NOW, version: '1.2.3' }
}
const rates = (r: Rates | { what: string; reason: string }): Rates => (isGap(r) ? assert.fail(JSON.stringify(r)) : r)
// Noon in New York: 16:00 UTC in summer, 17:00 UTC in winter.
// A Treasury row is published the evening of its day: a cut-off on 2024-06-05 is the first to see the row of 2024-06-04.
const JUNE_4 = Date.UTC(2024, 5, 4, 16) / 1000
const JUNE_5 = Date.UTC(2024, 5, 5, 16) / 1000
const DEC_14 = Date.UTC(2026, 11, 14, 17) / 1000
const US: Files = {
  'nominal-2023': [nom('2023-06-02', '5.2', '4.5', '3.7')],
  'nominal-2024': [nom('2024-03-04', '5.4', '4.6', '4.2'), nom('2024-06-04', '5.46', '4.77', '4.33')],
  'real-2024': [real('2024-06-04', '2.08')]
}
/** What a cut-off on 2024-06-04 can see: the row of 2024-06-03. */
const US4: Files = { 'nominal-2024': [nom('2024-06-03', '5.4', '4.8', '4.4')] }

test('ratesFor USD: now, 3 and 12 months ago, inflation expectation', async () => {
  const log: { url: string; agent: string }[] = []
  setHttp(source(US, log))
  const r = rates(await ratesFor(JUNE_5, 'USD', mem()))
  assert.deepEqual(r.now, { day: '2024-06-04', m3: 5.46, y2: 4.77, y10: 4.33 })
  assert.equal(r.ago3m?.day, '2024-03-04')
  // The 12-month mark 2023-06-05 has no row: the Friday before.
  assert.equal(r.ago12m?.day, '2023-06-02')
  assert.ok(!isGap(r.inflation))
  assert.deepEqual({ ...r.inflation, pct: Math.round(r.inflation.pct * 100) / 100 }, { pct: 2.25, date: '2024-06-04', kind: 'expected', source: 'US Treasury' })
  assert.equal(r.deposit, null)
  assert.equal(r.source, 'US Treasury')
  assert.equal(r.currency, 'USD')
  // One file per year, no year twice; the real curve only for the cut-off's year.
  assert.deepEqual(log.map((l) => l.url.split('data=')[1]).sort(), [
    'daily_treasury_real_yield_curve&field_tdr_date_value=2024',
    'daily_treasury_yield_curve&field_tdr_date_value=2023',
    'daily_treasury_yield_curve&field_tdr_date_value=2024'
  ])
  assert.ok(log.every((l) => l.agent === 'KandleOS/1.2.3 (contact@example.com)'))
})

test('ratesFor USD never takes the cut-off day itself or a day after it', async () => {
  setHttp(source({ ...US, 'nominal-2024': [...(US['nominal-2024'] as string[]), nom('2024-06-05', '5.5', '4.8', '4.28')], 'real-2024': [real('2024-06-04', '2.08'), real('2024-06-05', '2.2')] }))
  const r = rates(await ratesFor(JUNE_5, 'USD', mem()))
  assert.equal(r.now.day, '2024-06-04')
  assert.ok(!isGap(r.inflation) && r.inflation.date === '2024-06-04')
})

test('ratesFor: only rows already published at the cut-off time (New York)', async () => {
  const us = { ...US, 'nominal-2024': [nom('2024-06-03', '5.4', '4.8', '4.4'), nom('2024-06-04', '5.46', '4.77', '4.33')], 'real-2024': [real('2024-06-03', '2.1'), real('2024-06-04', '2.08')] }
  // 10:00 New York on 2024-06-04: that day's Treasury row comes out in the evening.
  setHttp(source(us))
  const ten = rates(await ratesFor(Date.UTC(2024, 5, 4, 14) / 1000, 'USD', mem()))
  assert.equal(ten.now.day, '2024-06-03')
  assert.ok(!isGap(ten.inflation) && ten.inflation.date === '2024-06-03')
  assert.deepEqual(await tenYearFor(Date.UTC(2024, 5, 4, 14) / 1000, 'USD', mem()), { pct: 4.4, date: '2024-06-03' })
  // One minute after midnight New York, the row of the day before counts.
  assert.equal(rates(await ratesFor(Date.UTC(2024, 5, 5, 4, 1) / 1000, 'USD', mem())).now.day, '2024-06-04')
  // ECB: the curve of 2026-12-14 is published on 2026-12-15 around midday CET, counted from 12:00 New York.
  setHttp(source(EU))
  for (const [utcHour, utcMin, want] of [[10, 0, '2026-12-11'], [16, 59, '2026-12-11'], [17, 0, '2026-12-14'], [18, 0, '2026-12-14']] as const) {
    const asOf = Date.UTC(2026, 11, 15, utcHour, utcMin) / 1000
    assert.equal(rates(await ratesFor(asOf, 'EUR', mem())).now.day, want, `${utcHour}:${utcMin} UTC`)
    assert.equal((await tenYearFor(asOf, 'EUR', mem()) as { date: string }).date, want)
  }
})

test('ratesFor EUR: an ECB row counts from 12:00 New York on the next TARGET business day', async () => {
  const seen = async (files: Files, cases: [number, string][]) => {
    for (const [at, want] of cases) {
      setHttp(source(files))
      assert.equal(rates(await ratesFor(at / 1000, 'EUR', mem())).now.day, want, new Date(at).toISOString())
      assert.equal((await tenYearFor(at / 1000, 'EUR', mem()) as { date: string }).date, want, new Date(at).toISOString())
    }
  }
  // Thursday 2026-12-10 and Friday 2026-12-11 (winter: New York is UTC-5). Friday's row comes out on Monday.
  await seen({ ...EU, curve: [...curve('2026-12-10', '2', '2', '3'), ...curve('2026-12-11', '2.1', '2.3', '3.3')] }, [
    [Date.UTC(2026, 11, 12, 18), '2026-12-10'], // Saturday 13:00
    [Date.UTC(2026, 11, 14, 16), '2026-12-10'], // Monday 11:00
    [Date.UTC(2026, 11, 14, 17), '2026-12-11'] // Monday 12:00
  ])
  // Easter 2026 (summer: UTC-4): Good Friday 3 April and Easter Monday 6 April are no TARGET days.
  await seen({ ...EU, curve: [...curve('2026-04-01', '2', '2', '3'), ...curve('2026-04-02', '2.1', '2.3', '3.3')] }, [
    [Date.UTC(2026, 3, 3, 17), '2026-04-01'], // Good Friday 13:00
    [Date.UTC(2026, 3, 6, 17), '2026-04-01'], // Easter Monday 13:00
    [Date.UTC(2026, 3, 7, 15, 59), '2026-04-01'], // Tuesday 11:59
    [Date.UTC(2026, 3, 7, 16), '2026-04-02'] // Tuesday 12:00
  ])
})

test('ratesFor: a tenor empty on the newest day comes from the newest day that has it, at most 7 days old; the Sharpe uses it', async () => {
  setHttp(source({ ...US, 'nominal-2024': [nom('2024-06-03', '5.4', '4.8', '4.4'), nom('2024-06-04', '', '4.77', '4.33')] }))
  const r = rates(await ratesFor(JUNE_5, 'USD', mem()))
  assert.equal(r.now.day, '2024-06-04')
  assert.deepEqual(r.levels, { m3: { pct: 5.4, date: '2024-06-03' }, y2: { pct: 4.77, date: '2024-06-04' }, y10: { pct: 4.33, date: '2024-06-04' } })
  assert.deepEqual(shortRate(r), { pct: 5.4, date: '2024-06-03', source: 'US Treasury' })
  const start = JUNE_5 - 400 * 86400
  const d: Daily = {
    symbol: 'AAPL',
    currency: 'USD',
    source: 'Alpaca',
    candles: Array.from({ length: 400 }, (_, i) => {
      const close = 100 + 10 * Math.sin(i / 9) + i * 0.05
      return { time: start + i * 86400, open: close, high: close * 1.01, low: close * 0.99, close, volume: 100 }
    })
  }
  const sheet = riskSheet(d, { what: 'Index', reason: 'x' }, r, { deals: [], filings: [], news: [], gaps: [] }, JUNE_5, 'de')
  const want = riskOf(yearSeries(d), 5.4)
  assert.ok(!('error' in want))
  assert.equal(sheet.facts.find((f) => f.label === 'Sharpe')?.value, want.sharpe)
  assert.equal(sheet.facts.find((f) => f.label === 'Zins 3 Monate')?.date, '2024-06-03')
  // 8 days before the cut-off day is too old: no 3-month level.
  setHttp(source({ ...US, 'nominal-2024': [nom('2024-05-28', '5.4', '4.8', '4.4'), nom('2024-06-04', '', '4.77', '4.33')] }))
  assert.equal(rates(await ratesFor(JUNE_5, 'USD', mem())).levels.m3, null)
})

test('ratesFor: a 12-month mark on a weekend takes the last day before, at most 7 days', async () => {
  // The cut-off of 2024-06-04 sees the rows up to 2024-06-03; target 2023-06-04 (a Sunday): 7 days before still counts, 8 days do not.
  setHttp(source({ ...US4, 'nominal-2023': [nom('2023-05-28', '5', '4', '3')] }))
  assert.equal(rates(await ratesFor(JUNE_4, 'USD', mem())).ago12m?.day, '2023-05-28')
  setHttp(source({ ...US4, 'nominal-2023': [nom('2023-05-27', '5', '4', '3')] }))
  assert.equal(rates(await ratesFor(JUNE_4, 'USD', mem())).ago12m, null)
  // A row without any value is no day.
  setHttp(source({ ...US4, 'nominal-2023': [nom('2023-06-01', '5', '4', '3'), nom('2023-06-02', '', '', '')] }))
  assert.equal(rates(await ratesFor(JUNE_4, 'USD', mem())).ago12m?.day, '2023-06-01')
})

test('ratesFor USD: negative real yield gives a higher expectation', async () => {
  setHttp(source({ 'nominal-2021': [nom('2021-01-04', '0.09', '0.11', '1.0')], 'real-2021': [real('2021-01-04', '-1.08')] }))
  const r = rates(await ratesFor(Date.UTC(2021, 0, 5, 17) / 1000, 'USD', mem()))
  assert.ok(!isGap(r.inflation))
  assert.equal(Math.round(r.inflation.pct * 100) / 100, 2.08)
})

test('ratesFor USD: expectation from the last day with both curves, none is a gap', async () => {
  setHttp(source({ ...US, 'real-2024': [real('2024-06-03', '2.1')], 'nominal-2024': [nom('2024-06-03', '5.4', '4.8', '4.4'), nom('2024-06-04', '5.46', '4.77', '4.33')] }))
  const r = rates(await ratesFor(JUNE_5, 'USD', mem()))
  assert.ok(!isGap(r.inflation))
  assert.deepEqual([Math.round(r.inflation.pct * 100) / 100, r.inflation.date], [2.3, '2024-06-03'])
  setHttp(source({ ...US, 'real-2024': [] }))
  assert.deepEqual(rates(await ratesFor(JUNE_5, 'USD', mem())).inflation, { what: 'Inflationserwartung 10 Jahre (Markt)', reason: 'Kein Wert bis zum Stichtag' })
})

const EU: Files = {
  curve: [...curve('2025-12-12', '1.9', '2.0', '2.6'), ...curve('2026-09-14', '2.0', '2.2', '2.9'), ...curve('2026-12-11', '2.1', '2.3', '3.3'), ...curve('2026-12-14', '9', '9', '9')],
  hicp: [hp('2026-11', '3.7'), hp('2026-10', '2.1')],
  deposit: [dp('2026-12-14', '2.5'), dp('2026-12-12', '2.25')]
}

test('ratesFor EUR: curve strictly before the cut-off day, HICP after the 20th', async () => {
  const log: { url: string; agent: string }[] = []
  setHttp(source(EU, log))
  const r = rates(await ratesFor(DEC_14, 'EUR', mem()))
  // The curve of the cut-off day itself is published the day after.
  assert.deepEqual(r.now, { day: '2026-12-11', m3: 2.1, y2: 2.3, y10: 3.3 })
  assert.equal(r.ago3m?.day, '2026-09-14')
  assert.equal(r.ago12m?.day, '2025-12-12')
  // November's HICP counts only from 20 December.
  assert.deepEqual(r.inflation, { pct: 2.1, date: '2026-10', kind: 'reported', source: 'EZB' })
  assert.deepEqual(r.deposit, { pct: 2.5, date: '2026-12-14' })
  assert.equal(r.source, 'EZB')
  assert.equal(r.currency, 'EUR')
  assert.ok(log.length === 3 && log.every((l) => l.agent === 'KandleOS/1.2.3 (contact@example.com)'))
  setHttp(source(EU))
  // 2026-12-20 is a Sunday; 18:00 UTC is 13:00 in New York.
  assert.deepEqual(rates(await ratesFor(Date.UTC(2026, 11, 20, 18) / 1000, 'EUR', mem())).inflation, { pct: 3.7, date: '2026-11', kind: 'reported', source: 'EZB' })
  setHttp(source({ ...EU, hicp: [hp('2026-11', '3.7')] }))
  assert.deepEqual(rates(await ratesFor(DEC_14, 'EUR', mem())).inflation, { what: 'Inflation Euroraum (gegenüber Vorjahr)', reason: 'Kein Wert bis zum Stichtag' })
})

test('ratesFor EUR: December HICP counts from 20 January; deposit at most 14 days old', async () => {
  const files = { ...EU, curve: curve('2027-01-15', '2', '2', '3'), hicp: [hp('2026-12', '2.9'), hp('2026-11', '3.7')], deposit: [dp('2027-01-04', '2.5')] }
  setHttp(source(files))
  const jan19 = rates(await ratesFor(Date.UTC(2027, 0, 19, 17) / 1000, 'EUR', mem()))
  assert.ok(!isGap(jan19.inflation) && jan19.inflation.date === '2026-11')
  assert.deepEqual(jan19.deposit, { what: 'EZB-Einlagesatz', reason: 'Kein Wert bis zum Stichtag' })
  setHttp(source(files))
  const jan20 = rates(await ratesFor(Date.UTC(2027, 0, 20, 17) / 1000, 'EUR', mem()))
  assert.ok(!isGap(jan20.inflation) && jan20.inflation.date === '2026-12')
  assert.equal(jan20.ago3m, null)
  // Exactly 14 days still counts; a later rate never.
  setHttp(source({ ...files, deposit: [dp('2027-01-05', '2.5'), dp('2027-01-21', '2.75')] }))
  assert.deepEqual(rates(await ratesFor(Date.UTC(2027, 0, 19, 17) / 1000, 'EUR', mem())).deposit, { pct: 2.5, date: '2027-01-05' })
})

test('ratesFor: source down is a gap with the neutral text', async () => {
  const down = { what: 'Zinslage', reason: 'Quelle hat nicht geantwortet' }
  setHttp(source({ ...US, 'nominal-2024': 503 }))
  assert.deepEqual(await ratesFor(JUNE_5, 'USD', mem()), down)
  setHttp(async () => reply('not xml'))
  assert.deepEqual(await ratesFor(JUNE_5, 'USD', mem()), down)
  // The raw error may carry a local path; it never reaches the text.
  setHttp(async () => {
    throw new Error('getaddrinfo ENOTFOUND C:\\Users\\x')
  })
  assert.deepEqual(await ratesFor(JUNE_5, 'USD', mem()), down)
  setHttp(source({ ...EU, curve: 500 }))
  assert.deepEqual(await ratesFor(DEC_14, 'EUR', mem()), down)
  const none = { what: 'Zinslage', reason: 'Kein Wert bis zum Stichtag' }
  setHttp(source({}))
  assert.deepEqual(await ratesFor(JUNE_5, 'USD', mem()), none)
  setHttp(source({ ...EU, curve: curve('2026-12-14', '2', '2', '3') }))
  assert.deepEqual(await ratesFor(DEC_14, 'EUR', mem()), none)
  setHttp(source({ 'nominal-2024': [nom('2024-06-04', '', '', '')] }))
  assert.deepEqual(await ratesFor(JUNE_5, 'USD', mem()), none)
})

test('ratesFor: a newest row more than 7 days before the cut-off is no rate situation', async () => {
  const none = { what: 'Zinslage', reason: 'Kein Wert bis zum Stichtag' }
  // 10 days old: a gap for ratesFor and tenYearFor alike.
  setHttp(source({ ...US, 'nominal-2024': [nom('2024-05-25', '5.4', '4.8', '4.4')] }))
  assert.deepEqual(await ratesFor(JUNE_4, 'USD', mem()), none)
  assert.deepEqual(await tenYearFor(JUNE_4, 'USD', mem()), { what: 'Zins 10 Jahre', reason: 'Kein Wert bis zum Stichtag' })
  setHttp(source({ ...EU, curve: curve('2026-12-04', '2', '2', '3') }))
  assert.deepEqual(await ratesFor(DEC_14, 'EUR', mem()), none)
  // Exactly 7 days still counts.
  setHttp(source({ ...US, 'nominal-2024': [nom('2024-05-28', '5.4', '4.8', '4.4')] }))
  assert.equal(rates(await ratesFor(JUNE_4, 'USD', mem())).now.day, '2024-05-28')
  setHttp(source({ ...EU, curve: curve('2026-12-07', '2', '2', '3') }))
  assert.equal(rates(await ratesFor(DEC_14, 'EUR', mem())).now.day, '2026-12-07')
})

test('ratesFor: a side source down leaves the curve', async () => {
  const down = 'Quelle hat nicht geantwortet'
  setHttp(source({ ...US, 'real-2024': 503 }))
  const us = rates(await ratesFor(JUNE_5, 'USD', mem()))
  assert.equal(us.now.y10, 4.33)
  assert.deepEqual(us.inflation, { what: 'Inflationserwartung 10 Jahre (Markt)', reason: down })
  assert.deepEqual(await tenYearFor(JUNE_5, 'USD', mem()), { pct: 4.33, date: '2024-06-04' })
  setHttp(source({ ...EU, hicp: 503, deposit: 500 }))
  const eu = rates(await ratesFor(DEC_14, 'EUR', mem()))
  assert.equal(eu.now.day, '2026-12-11')
  assert.deepEqual(eu.inflation, { what: 'Inflation Euroraum (gegenüber Vorjahr)', reason: down })
  assert.deepEqual(eu.deposit, { what: 'EZB-Einlagesatz', reason: down })
})

test('ratesFor on 2 January takes the last day of the year before', async () => {
  const log: { url: string; agent: string }[] = []
  setHttp(
    source(
      {
        'nominal-2023': [nom('2023-12-29', '5.4', '4.2', '3.9')],
        'nominal-2024': [nom('2024-10-02', '4.6', '3.6', '3.8'), nom('2024-12-31', '4.4', '4.2', '4.6')],
        'real-2024': [real('2024-12-31', '2.2')]
      },
      log
    )
  )
  const r = rates(await ratesFor(Date.UTC(2025, 0, 2, 17) / 1000, 'USD', mem()))
  assert.equal(r.now.day, '2024-12-31')
  assert.equal(r.ago3m?.day, '2024-10-02')
  // The 12-month mark 2024-01-02 has no 2024 row: the last of 2023, four days before.
  assert.equal(r.ago12m?.day, '2023-12-29')
  assert.ok(!isGap(r.inflation) && r.inflation.date === '2024-12-31')
  assert.deepEqual(log.map((l) => l.url.slice(-4)).sort(), ['2023', '2024', '2024', '2025', '2025'])
})

test('tenYearFor: USD from the Treasury, EUR from the ECB curve strictly before the day', async () => {
  setHttp(source(US))
  assert.deepEqual(await tenYearFor(JUNE_5, 'USD', mem()), { pct: 4.33, date: '2024-06-04' })
  const urls: { url: string; agent: string }[] = []
  setHttp(source({ curve: [...curve('2024-06-03', '3.5', '3.1', '3.2'), ...curve('2024-06-04', '3.5', '3.1', '3.3')] }, urls))
  assert.deepEqual(await tenYearFor(JUNE_4, 'EUR', mem()), { pct: 3.2, date: '2024-06-03' })
  assert.ok(urls.some((u) => /^https:\/\/data-api\.ecb\.europa\.eu\/service\/data\/YC\/B\.U2\.EUR\.4F\.G_N_A\.SV_C_YM\.SR_3M\+SR_2Y\+SR_10Y\?/.test(u.url)))
})

test('tenYearFor: zero and negative yields are values, an empty 10-year field falls back to the day before, never 0 %', async () => {
  setHttp(source({ curve: curve('2020-06-09', '-0.5', '-0.6', '-0.41') }))
  assert.deepEqual(await tenYearFor(Date.UTC(2020, 5, 10, 16) / 1000, 'EUR', mem()), { pct: -0.41, date: '2020-06-09' })
  setHttp(source({ 'nominal-2024': [nom('2024-06-04', '0', '0', '0')] }))
  assert.deepEqual(await tenYearFor(JUNE_5, 'USD', mem()), { pct: 0, date: '2024-06-04' })
  setHttp(source({ 'nominal-2024': [nom('2024-06-03', '5.4', '4.8', '4.4'), nom('2024-06-04', '5.46', '4.77', '')] }))
  assert.deepEqual(await tenYearFor(JUNE_5, 'USD', mem()), { pct: 4.4, date: '2024-06-03' })
  // EUR: the fallback stays strictly before the cut-off day.
  setHttp(source({ curve: [...curve('2026-12-10', '2', '2.2', '3.2'), ...curve('2026-12-11', '2.1', '2.3', ''), ...curve('2026-12-14', '9', '9', '9')] }))
  assert.deepEqual(await tenYearFor(DEC_14, 'EUR', mem()), { pct: 3.2, date: '2026-12-10' })
  // The fallback is held to 7 days as well: 2024-05-28 is 8 days before.
  setHttp(source({ 'nominal-2024': [nom('2024-05-28', '5.4', '4.8', '4.4'), nom('2024-06-04', '5.46', '4.77', '')] }))
  assert.deepEqual(await tenYearFor(JUNE_5, 'USD', mem()), { what: 'Zins 10 Jahre', reason: 'Kein Wert bis zum Stichtag' })
})

test('tenYearFor: a failed source keeps the old label and the neutral text; other currencies are a gap without a fetch', async () => {
  setHttp(source({ 'nominal-2024': 503 }))
  assert.deepEqual(await tenYearFor(JUNE_5, 'USD', mem()), { what: 'Zins 10 Jahre', reason: 'Quelle hat nicht geantwortet' })
  setHttp(source({ curve: 500 }))
  assert.deepEqual(await tenYearFor(JUNE_5, 'EUR', mem()), { what: 'Zins 10 Jahre', reason: 'Quelle hat nicht geantwortet' })
  setHttp(async () => assert.fail('no fetch'))
  assert.deepEqual(await tenYearFor(0, 'JPY', mem()), { what: 'Zins 10 Jahre', reason: 'Zins für JPY nicht verfügbar' })
})

test('ratesFor and tenYearFor on the same day fetch only once (cache)', async () => {
  let calls = 0
  const us = source(US)
  setHttp(async (u, i) => (calls++, us(u, i)))
  const o = mem()
  await ratesFor(JUNE_5, 'USD', o)
  const first = calls
  assert.deepEqual(await tenYearFor(JUNE_5, 'USD', o), { pct: 4.33, date: '2024-06-04' })
  assert.equal(calls, first)
  const eu = source(EU)
  setHttp(async (u, i) => (calls++, eu(u, i)))
  await ratesFor(DEC_14, 'EUR', o)
  const second = calls
  await tenYearFor(DEC_14, 'EUR', o)
  assert.equal(calls, second)
})

/** Treasury files plus a FRED answer; `fred` is a JSON body, a status number, or 'throw'. */
function withFred(fred: unknown, log: string[]): Http {
  const us = source(US)
  return async (url, init) => {
    if (!url.includes('stlouisfed.org')) return us(url, init)
    log.push(url)
    if (fred === 'throw') throw new Error(`socket hang up ${url}`)
    if (typeof fred === 'number') return reply('x', fred)
    return { ...reply(JSON.stringify(fred)), json: async () => fred }
  }
}
const obs = (date: string, value: string, vintage = '2024-06-04') => ({ realtime_start: vintage, realtime_end: vintage, date, value })

test('ratesFor USD with FRED key adds the reported inflation as published at the cut-off', async () => {
  const log: string[] = []
  setHttp(withFred({ observations: [obs('2024-05-01', '.'), obs('2024-04-01', '3.4'), obs('2024-03-01', '3.5')] }, log))
  const r = rates(await ratesFor(JUNE_5, 'USD', { ...mem(), fredKey: 'KEY123' }))
  assert.deepEqual(r.reported, { pct: 3.4, date: '2024-04', source: 'FRED' })
  assert.equal(r.inflation && !isGap(r.inflation) && r.inflation.kind, 'expected')
  // The day before the cut-off day (New York): the CPI of the cut-off day itself may not be out yet.
  assert.equal(log.length, 1)
  assert.ok(log[0].includes('realtime_start=2024-06-04&realtime_end=2024-06-04&observation_end=2024-06-04'))
  setHttp(withFred({ observations: [] }, log))
  await ratesFor(Date.UTC(2024, 5, 12, 13) / 1000, 'USD', { ...mem(), fredKey: 'KEY123' }) // 09:00 New York
  assert.ok(log[1].includes('realtime_start=2024-06-11&realtime_end=2024-06-11&observation_end=2024-06-11'))
  assert.ok(log[0].includes('series_id=CPIAUCSL&units=pc1') && log[0].includes('api_key=KEY123'))
})

test('ratesFor USD: a FRED value from another publication date or after the vintage is never used', async () => {
  for (const wrong of [obs('2024-04-01', '3.1', '2026-12-14'), { ...obs('2024-04-01', '3.1'), realtime_start: '2024-06-05' }, obs('2024-06-05', '3.1')]) {
    setHttp(withFred({ observations: [wrong] }, []))
    const r = rates(await ratesFor(JUNE_5, 'USD', { ...mem(), fredKey: 'KEY123' }))
    assert.ok(r.reported && isGap(r.reported), JSON.stringify(wrong))
  }
})

test('ratesFor USD without a FRED key makes no FRED request: a visible gap on the PC, nothing on the phone; EUR never asks', async () => {
  const log: string[] = []
  setHttp(withFred({ observations: [obs('2024-04-01', '3.4')] }, log))
  // The PC without a key: the user can add one, so the sheet says what is missing.
  assert.deepEqual(rates(await ratesFor(JUNE_5, 'USD', { ...mem(), fredKey: '' })).reported, { what: 'Inflation USA (gegenüber Vorjahr, damaliger Stand)', reason: 'Nur mit FRED-Schlüssel' })
  // The phone cannot hold a key: no gap the user could not act on.
  assert.equal(rates(await ratesFor(JUNE_5, 'USD', mem())).reported, undefined)
  const eu = source(EU)
  setHttp(async (u, i) => (u.includes('stlouisfed') ? assert.fail('no FRED for EUR') : eu(u, i)))
  assert.equal(rates(await ratesFor(DEC_14, 'EUR', { ...mem(), fredKey: 'KEY123' })).reported, undefined)
  assert.equal(log.length, 0)
})

test('ratesFor USD: a FRED failure is a gap without the key and leaves curve and expectation', async () => {
  for (const bad of [503, 'throw', { observations: 'x' }, { observations: [obs('2024-05-01', '.')] }, { observations: [obs('2024-05-01', 'abc')] }]) {
    setHttp(withFred(bad, []))
    const r = rates(await ratesFor(JUNE_5, 'USD', { ...mem(), fredKey: 'KEY123' }))
    assert.ok(r.reported && isGap(r.reported))
    assert.ok(!JSON.stringify(r.reported).includes('KEY123'))
    assert.equal(r.now.day, '2024-06-04')
    assert.ok(!isGap(r.inflation))
  }
})

test('tenYearFor never asks FRED', async () => {
  const us = source(US)
  setHttp(async (u, i) => (u.includes('stlouisfed') ? assert.fail('no FRED') : us(u, i)))
  assert.deepEqual(await tenYearFor(JUNE_5, 'USD', { ...mem(), fredKey: 'KEY123' }), { pct: 4.33, date: '2024-06-04' })
})

test('ratesFor USD: a rejected FRED key says so, without the key; other errors stay neutral', async () => {
  for (const [status, reason] of [[400, 'FRED-Schlüssel abgelehnt'], [401, 'FRED-Schlüssel abgelehnt'], [403, 'FRED-Schlüssel abgelehnt'], [500, 'Quelle hat nicht geantwortet'], [429, 'Quelle hat nicht geantwortet']] as const) {
    setHttp(withFred(status, []))
    const r = rates(await ratesFor(JUNE_5, 'USD', { ...mem(), fredKey: 'KEY123' }))
    assert.deepEqual(r.reported, { what: 'Inflation USA (gegenüber Vorjahr, damaliger Stand)', reason }, String(status))
    assert.ok(!JSON.stringify(r).includes('KEY123'))
  }
})

test('ratesFor USD: the newest FRED observation by date, whatever the order of the answer', async () => {
  setHttp(withFred({ observations: [obs('2024-02-01', '3.2'), obs('2024-04-01', '3.4'), obs('2024-03-01', '3.5')] }, []))
  assert.deepEqual(rates(await ratesFor(JUNE_5, 'USD', { ...mem(), fredKey: 'KEY123' })).reported, { pct: 3.4, date: '2024-04', source: 'FRED' })
})
