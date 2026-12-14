import { test, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import { fetchHttp, setHttp } from './http.ts'
import { setLang } from '../shared/i18n.ts'
import { ecbFx, euroTenYear, tenYearFor } from './ecb.ts'

setLang('de')
afterEach(() => setHttp(fetchHttp))

const reply = (body: string, status = 200) => ({ status, ok: status < 300, json: async () => ({}), text: async () => body, setCookies: [] })
const FX_HEAD = 'KEY,FREQ,CURRENCY,CURRENCY_DENOM,EXR_TYPE,EXR_SUFFIX,TIME_PERIOD,OBS_VALUE,OBS_STATUS,TITLE'
const fx = (cur: string, d: string, v: string) => `EXR.D.${cur}.EUR.SP00.A,D,${cur},EUR,SP00,A,${d},${v},A,"US dollar/Euro, ECB reference rate"`
const csv = (...rows: string[]) => [FX_HEAD, ...rows].join('\n')
const YC_HEAD = 'KEY,FREQ,REF_AREA,CURRENCY,PROVIDER_FM,INSTRUMENT_FM,PROVIDER_FM_ID,DATA_TYPE_FM,TIME_PERIOD,OBS_VALUE,TITLE'
const yc = (d: string, v: string) => `YC.B.U2.EUR.4F.G_N_A.SV_C_YM.SR_10Y,B,U2,EUR,4F,G_N_A,SV_C_YM,SR_10Y,${d},${v},"Yield, 10y"`

test('cross rate GBP→USD over EUR', async () => {
  const urls: string[] = []
  setHttp(async (u) => (urls.push(u), reply(csv(fx('USD', '2025-12-22', '1.2'), fx('GBP', '2025-12-22', '0.8')))))
  const r = await ecbFx('GBP', 'USD', '2025-12-22', '1')
  assert.ok('rate' in r)
  assert.ok(Math.abs(r.rate - 1.5) < 1e-12)
  assert.equal(r.date, '2025-12-22')
  assert.match(urls[0], /D\.GBP\+USD\.EUR\.SP00\.A\?startPeriod=2025-12-08&endPeriod=2025-12-22/)
})

test('EUR itself is 1 without a fetch, minor units divide by 100', async () => {
  setHttp(async () => assert.fail('no fetch'))
  assert.deepEqual(await ecbFx('EUR', 'EUR', '2025-12-22', '1'), { rate: 1, date: '2025-12-22' })
  assert.deepEqual(await ecbFx('GBp', 'GBP', '2025-12-22', '1'), { rate: 0.01, date: '2025-12-22' })
  setHttp(async () => reply(csv(fx('GBP', '2025-12-22', '0.8'))))
  const r = await ecbFx('GBp', 'EUR', '2025-12-22', '1')
  assert.ok('rate' in r && Math.abs(r.rate - 0.0125) < 1e-12)
})

test('a holiday takes the last rate before, with its date', async () => {
  setHttp(async () => reply(csv(fx('USD', '2025-12-23', '1.17'), fx('USD', '2025-12-24', '1.18'))))
  assert.deepEqual(await ecbFx('EUR', 'USD', '2025-12-25', '1'), { rate: 1.18, date: '2025-12-24' })
})

test('never a rate after the day', async () => {
  setHttp(async () => reply(csv(fx('USD', '2025-12-26', '1.19'))))
  const r = await ecbFx('EUR', 'USD', '2025-12-25', '1')
  assert.ok('reason' in r)
})

test('a rate older than 7 days is a gap (dead TWD series)', async () => {
  setHttp(async () => reply(csv(fx('USD', '2025-12-10', '1.1'))))
  assert.ok('reason' in (await ecbFx('EUR', 'USD', '2025-12-18', '1')))
  setHttp(async () => reply(''))
  assert.deepEqual(await ecbFx('EUR', 'TWD', '2025-12-18', '1'), { what: 'Wechselkurs', reason: 'Kein Kurs' })
})

test('unknown currency → gap', async () => {
  setHttp(async () => reply('', 404))
  assert.deepEqual(await ecbFx('EUR', 'XYZ', '2025-12-22', '1'), { what: 'Wechselkurs', reason: 'Kein Kurs' })
  setHttp(async () => assert.fail('no fetch'))
  assert.ok('reason' in (await ecbFx('EUR', '../x', '2025-12-22', '1')))
  // A day of the right shape that is no calendar day is bad input, not a source that did not answer.
  for (const day of ['2025-13-45', '2025-02-30']) assert.deepEqual(await ecbFx('EUR', 'USD', day, '1'), { what: 'Wechselkurs', reason: 'Kein Kurs' }, day)
})

test('euroTenYear: last value strictly before the cut-off day (the curve of a day is published the day after)', async () => {
  const urls: string[] = []
  setHttp(async (u, init) => (urls.push(u + '|' + init.headers?.['User-Agent']), reply([YC_HEAD, yc('2025-12-23', '2.99'), yc('2025-12-24', '3.01'), yc('2025-12-25', '3.05'), yc('2025-12-29', '3.1')].join('\n'))))
  // 2025-12-25 16:00 UTC is noon in New York
  assert.deepEqual(await euroTenYear(Date.UTC(2025, 11, 25, 16) / 1000, '1.2.3'), { pct: 3.01, date: '2025-12-24' })
  assert.match(urls[0], /SR_10Y\?startPeriod=2025-12-11&endPeriod=2025-12-25&format=csvdata\|KandleOS\/1\.2\.3 \(contact@example\.com\)$/)
})

test('euroTenYear: a negative or zero yield is a value with its own date (2019–2022), an empty cell is none', async () => {
  const june10 = Date.UTC(2020, 5, 10, 16) / 1000
  setHttp(async () => reply([YC_HEAD, yc('2020-06-04', '0.02'), yc('2020-06-08', '-0.38'), yc('2020-06-09', '-0.41'), yc('2020-06-10', '-0.5')].join('\n')))
  assert.deepEqual(await euroTenYear(june10, '1'), { pct: -0.41, date: '2020-06-09' })
  setHttp(async () => reply([YC_HEAD, yc('2020-06-08', '-0.38'), yc('2020-06-09', '0')].join('\n')))
  assert.deepEqual(await euroTenYear(june10, '1'), { pct: 0, date: '2020-06-09' })
  setHttp(async () => reply([YC_HEAD, yc('2020-06-08', '-0.38'), yc('2020-06-09', '')].join('\n')))
  assert.deepEqual(await euroTenYear(june10, '1'), { pct: -0.38, date: '2020-06-08' })
  setHttp(async () => reply([YC_HEAD, yc('2020-06-08', '-0.38'), yc('2020-06-09', '  ')].join('\n')))
  assert.deepEqual(await euroTenYear(june10, '1'), { pct: -0.38, date: '2020-06-08' })
})

test('a broken answer → gap, no throw', async () => {
  setHttp(async () => { throw new Error('down') })
  assert.deepEqual(await ecbFx('EUR', 'USD', '2025-12-22', '1'), { what: 'Wechselkurs', reason: 'Quelle hat nicht geantwortet' })
  assert.deepEqual(await euroTenYear(Date.UTC(2025, 11, 25, 16) / 1000, '1'), { what: 'Zins 10 Jahre', reason: 'Quelle hat nicht geantwortet' })
  setHttp(async () => reply('garbage', 500))
  assert.ok('reason' in (await euroTenYear(Date.UTC(2025, 11, 25, 16) / 1000, '1')))
  setHttp(async () => reply('not,csv\nx,y'))
  assert.ok('reason' in (await ecbFx('EUR', 'USD', '2025-12-22', '1')))
})

test('tenYearFor: other currencies are a gap naming the currency', async () => {
  setHttp(async () => assert.fail('no fetch'))
  assert.deepEqual(await tenYearFor(0, 'JPY', '1'), { what: 'Zins 10 Jahre', reason: 'Zins für JPY nicht verfügbar' })
})

test('tenYearFor: USD goes to the Treasury, EUR to the ECB curve', async () => {
  const urls: string[] = []
  const june4 = Date.UTC(2024, 5, 4, 16) / 1000
  const xml = '<feed><entry><content><m:properties><d:NEW_DATE m:type="Edm.DateTime">2024-06-04T00:00:00</d:NEW_DATE><d:BC_10YEAR m:type="Edm.Double">4.33</d:BC_10YEAR></m:properties></content></entry></feed>'
  setHttp(async (u) => (urls.push(u), reply(xml)))
  assert.deepEqual(await tenYearFor(june4, 'USD', '1'), { pct: 4.33, date: '2024-06-04' })
  assert.match(urls[0], /^https:\/\/home\.treasury\.gov\//)
  urls.length = 0
  setHttp(async (u) => (urls.push(u), reply([YC_HEAD, yc('2024-06-03', '3.2'), yc('2024-06-04', '3.3')].join('\n'))))
  assert.deepEqual(await tenYearFor(june4, 'EUR', '1'), { pct: 3.2, date: '2024-06-03' })
  assert.match(urls[0], /^https:\/\/data-api\.ecb\.europa\.eu\/service\/data\/YC\/B\.U2\.EUR\.4F\.G_N_A\.SV_C_YM\.SR_10Y\?/)
})

test('minor units GBX, ILA, ZAc divide by 100', async () => {
  for (const [minor, cur] of [['GBX', 'GBP'], ['ILA', 'ILS'], ['ZAc', 'ZAR']]) {
    setHttp(async () => reply(csv(fx(cur, '2025-12-22', '2'))))
    const r = await ecbFx(minor, 'EUR', '2025-12-22', '1')
    assert.ok('rate' in r && Math.abs(r.rate - 0.005) < 1e-12, minor)
  }
})

test('exactly 7 days old counts, 8 days is a gap; Infinity is no rate', async () => {
  setHttp(async () => reply(csv(fx('USD', '2025-12-15', '1.1'))))
  assert.deepEqual(await ecbFx('EUR', 'USD', '2025-12-22', '1'), { rate: 1.1, date: '2025-12-15' })
  assert.ok('reason' in (await ecbFx('EUR', 'USD', '2025-12-23', '1')))
  setHttp(async () => reply(csv(fx('USD', '2025-12-22', 'Infinity'))))
  assert.ok('reason' in (await ecbFx('EUR', 'USD', '2025-12-22', '1')))
})

test('both ECB calls wait 30 seconds, as the SEC does', async () => {
  const waits: number[] = []
  setHttp(async (_u, init) => (waits.push(init.timeoutMs), reply(csv(fx('USD', '2025-12-22', '1.1')))))
  await ecbFx('EUR', 'USD', '2025-12-22', '1')
  await euroTenYear(Date.UTC(2025, 11, 25, 16) / 1000, '1')
  assert.deepEqual(waits, [30_000, 30_000])
})
