import { test, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import { fetchHttp, setHttp } from './http.ts'
import { setLang } from '../shared/i18n.ts'
import { ecbFx, ecbCurve, ecbHicp, ecbDeposit } from './ecb.ts'

setLang('de')
afterEach(() => setHttp(fetchHttp))

const reply = (body: string, status = 200) => ({ status, ok: status < 300, json: async () => ({}), text: async () => body, setCookies: [] })
const FX_HEAD = 'KEY,FREQ,CURRENCY,CURRENCY_DENOM,EXR_TYPE,EXR_SUFFIX,TIME_PERIOD,OBS_VALUE,OBS_STATUS,TITLE'
const fx = (cur: string, d: string, v: string) => `EXR.D.${cur}.EUR.SP00.A,D,${cur},EUR,SP00,A,${d},${v},A,"US dollar/Euro, ECB reference rate"`
const csv = (...rows: string[]) => [FX_HEAD, ...rows].join('\n')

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

test('a broken answer → gap, no throw', async () => {
  setHttp(async () => { throw new Error('down') })
  assert.deepEqual(await ecbFx('EUR', 'USD', '2025-12-22', '1'), { what: 'Wechselkurs', reason: 'Quelle hat nicht geantwortet' })
  setHttp(async () => reply('garbage', 500))
  assert.ok('reason' in (await ecbFx('EUR', 'USD', '2025-12-22', '1')))
  setHttp(async () => reply('not,csv\nx,y'))
  assert.ok('reason' in (await ecbFx('EUR', 'USD', '2025-12-22', '1')))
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

test('ECB calls wait 30 seconds, as the SEC does', async () => {
  const waits: number[] = []
  setHttp(async (_u, init) => (waits.push(init.timeoutMs), reply(csv(fx('USD', '2025-12-22', '1.1')))))
  await ecbFx('EUR', 'USD', '2025-12-22', '1')
  await ecbCurve('2025-12-25', mem().o)
  assert.deepEqual(waits, [30_000, 30_000])
})

const mem = () => {
  const m = new Map<string, { savedAt: number; body: string }>()
  // Monday 2026-12-14, 13:00 in New York.
  let now = Date.UTC(2026, 11, 14, 18)
  return { m, tick: (ms: number) => (now += ms), o: { cache: { read: async (k: string) => m.get(k) ?? null, write: async (k: string, body: string) => void m.set(k, { savedAt: now, body }) }, now: () => now, version: '1' } }
}
const CV_HEAD = 'KEY,FREQ,REF_AREA,CURRENCY,PROVIDER_FM,INSTRUMENT_FM,PROVIDER_FM_ID,DATA_TYPE_FM,TIME_PERIOD,OBS_VALUE,OBS_STATUS,OBS_CONF'
const cv = (ten: string, d: string, v: string) => `YC.B.U2.EUR.4F.G_N_A.SV_C_YM.SR_${ten},B,U2,EUR,4F,G_N_A,SV_C_YM,SR_${ten},${d},${v},A,F`
const HP_HEAD = 'KEY,FREQ,REF_AREA,ADJUSTMENT,ICP_ITEM,DATA_PROVIDER,ICP_SUFFIX,TIME_PERIOD,OBS_VALUE,EMBARGO_TIME,COMMENT_OBS,PRE_BREAK_VALUE'
const hp = (d: string, v: string) => `HICP.M.U2.N.000000.4D0.ANR,M,U2,N,000000,4D0,ANR,${d},${v},,,`
const DP_HEAD = 'KEY,FREQ,REF_AREA,CURRENCY,PROVIDER_FM,INSTRUMENT_FM,PROVIDER_FM_ID,DATA_TYPE_FM,TIME_PERIOD,OBS_VALUE'
const dp = (d: string, v: string) => `FM.D.U2.EUR.4F.KR.DFR.LEV,D,U2,EUR,4F,KR,DFR,LEV,${d},${v}`

test('ecbCurve merges the three tenors of one answer by day', async () => {
  const urls: string[] = []
  setHttp(async (u) => (urls.push(u), reply([CV_HEAD, cv('3M', '2026-12-01', '2.1'), cv('2Y', '2026-12-01', '2.3'), cv('10Y', '2026-12-01', '3.3')].join('\n'))))
  assert.deepEqual(await ecbCurve('2026-12-14', mem().o), [{ day: '2026-12-01', m3: 2.1, y2: 2.3, y10: 3.3 }])
  assert.equal(urls.length, 1)
  assert.match(urls[0], /SR_3M\+SR_2Y\+SR_10Y\?startPeriod=2025-11-01&endPeriod=2026-12-14/)
})

test('ecbCurve keeps negative and zero yields, drops empty ones', async () => {
  setHttp(async () => reply([CV_HEAD, cv('3M', '2020-06-09', '-0.41'), cv('2Y', '2020-06-09', '0'), cv('10Y', '2020-06-09', '')].join('\n')))
  assert.deepEqual(await ecbCurve('2020-06-10', mem().o), [{ day: '2020-06-09', m3: -0.41, y2: 0, y10: null }])
})

test('ecbHicp reads month and value', async () => {
  const urls: string[] = []
  setHttp(async (u) => (urls.push(u), reply([HP_HEAD, hp('2026-11', '3.7'), hp('2026-10', '')].join('\n'))))
  assert.deepEqual(await ecbHicp('2026-12-14', mem().o), [{ month: '2026-11', pct: 3.7 }])
  assert.match(urls[0], /HICP\/M\.U2\.N\.000000\.4D0\.ANR\?startPeriod=2026-08&endPeriod=2026-12/)
})

test('ecbDeposit reads days, a negative rate stays', async () => {
  const urls: string[] = []
  setHttp(async (u) => (urls.push(u), reply([DP_HEAD, dp('2026-12-14', '2.5'), dp('2026-12-13', '-0.5')].join('\n'))))
  assert.deepEqual(await ecbDeposit('2026-12-14', mem().o), [{ day: '2026-12-14', pct: 2.5 }, { day: '2026-12-13', pct: -0.5 }])
  assert.match(urls[0], /FM\/D\.U2\.EUR\.4F\.KR\.DFR\.LEV\?startPeriod=2026-11-17&endPeriod=2026-12-14/)
})

const HOUR = 3_600_000
const deposit = (...rows: string[]) => async () => reply([DP_HEAD, ...rows].join('\n'))

test('ecb series are cached per cut-off month; empty and failed answers are not cached', async () => {
  const c = mem()
  let n = 0
  const one = deposit(dp('2026-12-14', '2.5'))
  setHttp(async () => (n++, one()))
  await ecbDeposit('2026-12-14', c.o)
  await ecbDeposit('2026-12-10', c.o)
  await ecbDeposit('2026-12-01', c.o)
  assert.equal(n, 1)
  assert.deepEqual([...c.m.keys()], ['ecb-deposit-2026-12'])
  await ecbDeposit('2026-11-30', c.o)
  assert.equal(n, 2)
  assert.ok([...c.m.keys()].every((k) => k.startsWith('ecb-')))
  const e = mem()
  setHttp(async () => reply('', 404))
  assert.deepEqual(await ecbCurve('2026-12-14', e.o), [])
  setHttp(async () => reply(''))
  assert.deepEqual(await ecbHicp('2026-12-14', e.o), [])
  assert.equal(e.m.size, 0)
  setHttp(async () => reply('x', 500))
  await assert.rejects(ecbDeposit('2026-12-14', e.o))
  e.m.set('ecb-deposit-2026-12', { savedAt: e.o.now(), body: '{broken' })
  setHttp(deposit(dp('2026-12-14', '2.5')))
  assert.equal((await ecbDeposit('2026-12-14', e.o)).length, 1)
})

test('the running month is fetched up to today; its file counts until the next 12:00 in New York', async () => {
  const c = mem()
  const urls: string[] = []
  let n = 0
  setHttp(async (u) => (n++, urls.push(u), deposit(dp('2026-12-14', '2.5'))()))
  await ecbDeposit('2026-12-10', c.o)
  assert.match(urls[0], /startPeriod=2026-11-17&endPeriod=2026-12-14&/)
  // Tuesday 11:00 New York: still the same publication day.
  c.tick(22 * HOUR)
  await ecbDeposit('2026-12-14', c.o)
  assert.equal(n, 1)
  // Tuesday 12:00 New York: a new curve row counts, the file is too old.
  c.tick(HOUR)
  await ecbDeposit('2026-12-14', c.o)
  assert.equal(n, 2)
  // Saved before noon, read after it on the same day: fetched again (a day-long reuse would miss that day's row).
  const early = mem()
  early.m.set('ecb-deposit-2026-12', { savedAt: Date.UTC(2026, 11, 14, 16), body: JSON.stringify([{ day: '2026-12-11', pct: 2 }]) })
  assert.deepEqual(await ecbDeposit('2026-12-14', early.o), [{ day: '2026-12-14', pct: 2.5 }])
  assert.equal(n, 3)
})

test('a past month is cached for good only when saved after it ended', async () => {
  const c = mem()
  const urls: string[] = []
  let n = 0
  setHttp(async (u) => (n++, urls.push(u), reply([CV_HEAD, ...['3M', '2Y', '10Y'].map((k) => cv(k, '2026-11-27', '2'))].join('\n'))))
  const body = JSON.stringify([{ day: '2026-11-26', m3: 1, y2: 1, y10: 1 }])
  // 1 December 01:00 New York: November is over.
  c.m.set('ecb-curve-2026-11', { savedAt: Date.UTC(2026, 11, 1, 6), body })
  c.tick(400 * 24 * HOUR)
  assert.equal((await ecbCurve('2026-11-27', c.o))[0].day, '2026-11-26')
  assert.equal(n, 0)
  // 30 November 22:00 New York: saved during the month, so it may lack its last days.
  c.m.set('ecb-curve-2026-11', { savedAt: Date.UTC(2026, 11, 1, 3), body })
  assert.equal((await ecbCurve('2026-11-27', c.o)).at(-1)?.day, '2026-11-27')
  assert.equal(n, 1)
  assert.match(urls[0], /startPeriod=2025-10-01&endPeriod=2026-11-30&/)
})

test('rows after the cut-off day in a cached month file never pass', async () => {
  const c = mem()
  setHttp(async () => assert.fail('cached'))
  c.m.set('ecb-deposit-2026-12', { savedAt: c.o.now(), body: JSON.stringify([{ day: '2026-12-10', pct: 2 }, { day: '2026-12-14', pct: 2.5 }]) })
  assert.deepEqual(await ecbDeposit('2026-12-12', c.o), [{ day: '2026-12-10', pct: 2 }])
  c.m.set('ecb-curve-2026-12', { savedAt: c.o.now(), body: JSON.stringify([{ day: '2026-12-10', m3: 2, y2: 2, y10: 3 }, { day: '2026-12-14', m3: 9, y2: 9, y10: 9 }]) })
  assert.deepEqual((await ecbCurve('2026-12-12', c.o)).map((r) => r.day), ['2026-12-10'])
})

test('a cached file of the wrong shape is fetched again', async () => {
  for (const body of ['[1,2]', '{"day":"2026-12-10"}', JSON.stringify([{ day: '2026-12-10' }]), JSON.stringify([{ day: '2026-12-10', pct: '2' }]), JSON.stringify([{ day: 'x', pct: 2 }])]) {
    const c = mem()
    c.m.set('ecb-deposit-2026-12', { savedAt: c.o.now(), body })
    setHttp(deposit(dp('2026-12-14', '2.5')))
    assert.deepEqual(await ecbDeposit('2026-12-14', c.o), [{ day: '2026-12-14', pct: 2.5 }], body)
  }
  const c = mem()
  c.m.set('ecb-curve-2026-12', { savedAt: c.o.now(), body: JSON.stringify([{ day: '2026-12-10', m3: '2', y2: null, y10: 3 }]) })
  setHttp(async () => reply([CV_HEAD, cv('3M', '2026-12-11', '2.1')].join('\n')))
  assert.deepEqual(await ecbCurve('2026-12-14', c.o), [{ day: '2026-12-11', m3: 2.1, y2: null, y10: null }])
})
