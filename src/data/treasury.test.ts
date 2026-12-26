import { test, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import { fetchHttp, setHttp } from './http.ts'
import { setLang } from '../shared/i18n.ts'
import { treasuryYear } from './treasury.ts'

setLang('de')
afterEach(() => setHttp(fetchHttp))

const xml = (...r: string[]) => `<feed>${r.join('')}</feed>`
const reply = (body: string, status = 200) => ({ status, ok: status < 300, json: async () => ({}), text: async () => body, setCookies: [] })
const DAY = 86_400_000
const nom = (d: string, m3: string, y2: string, y10: string) =>
  `<entry><content><m:properties><d:NEW_DATE m:type="Edm.DateTime">${d}T00:00:00</d:NEW_DATE><d:BC_3MONTH m:type="Edm.Double">${m3}</d:BC_3MONTH><d:BC_2YEAR m:type="Edm.Double">${y2}</d:BC_2YEAR><d:BC_10YEAR m:type="Edm.Double">${y10}</d:BC_10YEAR></m:properties></content></entry>`
const real = (d: string, v: string) =>
  `<entry><content><m:properties><d:NEW_DATE m:type="Edm.DateTime">${d}T00:00:00</d:NEW_DATE><d:TC_5YEAR m:type="Edm.Double">0.5</d:TC_5YEAR><d:TC_10YEAR m:type="Edm.Double">${v}</d:TC_10YEAR></m:properties></content></entry>`
const fakeCache = () => {
  const m = new Map<string, { savedAt: number; body: string }>()
  let t = Date.UTC(2024, 5, 4)
  return {
    m,
    clock: { set: (v: number) => (t = v) },
    opts: {
      cache: { read: async (k: string) => m.get(k) ?? null, write: async (k: string, body: string) => void m.set(k, { savedAt: t, body }) },
      now: () => t,
      version: '1.2.3'
    }
  }
}

test('treasuryYear reads 3 months, 2 and 10 years of a year file', async () => {
  const urls: string[] = []
  const agents: string[] = []
  setHttp(async (u, init) => (urls.push(u), agents.push(init.headers?.['User-Agent'] ?? ''), reply(xml(nom('2024-06-03', '5.47', '4.80', '4.43'), nom('2024-06-04', '5.46', '4.77', '4.33')))))
  const r = await treasuryYear(2024, 'nominal', fakeCache().opts)
  assert.deepEqual(r[1], { day: '2024-06-04', m3: 5.46, y2: 4.77, y10: 4.33 })
  assert.ok(urls[0].endsWith('data=daily_treasury_yield_curve&field_tdr_date_value=2024'))
  assert.deepEqual(agents, ['KandleOS/1.2.3 kandleos@proton.me'])
})

test('treasuryYear keeps 0.00 and negative values, skips empty fields', async () => {
  const nul = `<entry><content><m:properties><d:NEW_DATE m:type="Edm.DateTime">2020-03-26T00:00:00</d:NEW_DATE><d:BC_3MONTH m:type="Edm.Double" m:null="true" />\n <d:BC_2YEAR m:type="Edm.Double">0.20</d:BC_2YEAR><d:BC_10YEAR m:type="Edm.Double">0.80</d:BC_10YEAR></m:properties></content></entry>`
  setHttp(async () => reply(xml(nom('2020-03-25', '0.00', '0.30', '0.80'), nul)))
  const r = await treasuryYear(2020, 'nominal', fakeCache().opts)
  assert.deepEqual(r, [
    { day: '2020-03-25', m3: 0, y2: 0.3, y10: 0.8 },
    { day: '2020-03-26', m3: null, y2: 0.2, y10: 0.8 }
  ])
  const urls: string[] = []
  const empty = `<entry><content><m:properties><d:NEW_DATE m:type="Edm.DateTime">2021-01-05T00:00:00</d:NEW_DATE><d:TC_10YEAR m:type="Edm.Double" m:null="true" /></m:properties></content></entry>`
  setHttp(async (u) => (urls.push(u), reply(xml(real('2021-01-04', '-1.08'), empty))))
  assert.deepEqual(await treasuryYear(2021, 'real', fakeCache().opts), [{ day: '2021-01-04', y10: -1.08 }])
  assert.ok(urls[0].endsWith('data=daily_treasury_real_yield_curve&field_tdr_date_value=2021'))
})

test('treasuryYear caches a past year for good and the current year for a day', async () => {
  let calls = 0
  setHttp(async () => (calls++, reply(xml(nom('2023-06-05', '5', '4', '3')))))
  const c = fakeCache()
  await treasuryYear(2023, 'nominal', c.opts)
  c.clock.set(Date.UTC(2024, 5, 4) + 400 * DAY)
  await treasuryYear(2023, 'nominal', c.opts)
  assert.equal(calls, 1)
  c.clock.set(Date.UTC(2024, 5, 4))
  await treasuryYear(2024, 'nominal', c.opts)
  await treasuryYear(2024, 'nominal', c.opts)
  assert.equal(calls, 2)
  c.clock.set(Date.UTC(2024, 5, 4) + 25 * 3_600_000)
  await treasuryYear(2024, 'nominal', c.opts)
  assert.equal(calls, 3)
})

test('treasuryYear trusts a file for good only when it was saved after its year ended', async () => {
  let calls = 0
  setHttp(async () => (calls++, reply(xml(nom('2024-12-30', '5', '4', '3')))))
  const c = fakeCache()
  const body = JSON.stringify([{ day: '2024-12-20', m3: 5, y2: 4, y10: 3 }])
  c.m.set('treasury-nominal-2024', { savedAt: Date.UTC(2024, 11, 20), body })
  c.clock.set(Date.UTC(2025, 0, 5))
  assert.equal((await treasuryYear(2024, 'nominal', c.opts))[0].day, '2024-12-30')
  assert.equal(calls, 1)
  c.m.set('treasury-nominal-2024', { savedAt: Date.UTC(2025, 0, 3), body })
  c.clock.set(Date.UTC(2026, 5, 1))
  assert.equal((await treasuryYear(2024, 'nominal', c.opts))[0].day, '2024-12-20')
  assert.equal(calls, 1)
  // 31 December 21:00 New York is already 1 January in UTC, but that day's row is not in the file yet.
  c.m.set('treasury-nominal-2024', { savedAt: Date.UTC(2025, 0, 1, 2), body })
  assert.equal((await treasuryYear(2024, 'nominal', c.opts))[0].day, '2024-12-30')
  assert.equal(calls, 2)
})

test('treasuryYear fetches again when the cache file is damaged', async () => {
  setHttp(async () => reply(xml(nom('2023-06-05', '5', '4', '3'))))
  const c = fakeCache()
  c.m.set('treasury-nominal-2023', { savedAt: Date.UTC(2024, 5, 4), body: '{broken' })
  assert.equal((await treasuryYear(2023, 'nominal', c.opts)).length, 1)
})

test('treasuryYear does not cache a failed or empty answer', async () => {
  const c = fakeCache()
  setHttp(async () => reply('', 503))
  await assert.rejects(treasuryYear(2024, 'nominal', c.opts))
  setHttp(async () => reply('<feed/>'))
  assert.deepEqual(await treasuryYear(2024, 'nominal', c.opts), [])
  setHttp(async () => reply('not xml'))
  await assert.rejects(treasuryYear(2024, 'real', c.opts))
  assert.equal(c.m.size, 0)
})

test('treasuryYear: the running year counts only on the New York day it was saved', async () => {
  let calls = 0
  setHttp(async () => (calls++, reply(xml(nom('2024-06-03', '5', '4', '3')))))
  const c = fakeCache()
  // 2024-06-03 23:00 New York.
  c.clock.set(Date.UTC(2024, 5, 4, 3))
  await treasuryYear(2024, 'nominal', c.opts)
  // Two hours later it is 2024-06-04 in New York: the row of 2024-06-03 now counts, so fetch again.
  c.clock.set(Date.UTC(2024, 5, 4, 5))
  await treasuryYear(2024, 'nominal', c.opts)
  assert.equal(calls, 2)
  // 2024-06-04 23:00 New York: still the day of the last save.
  c.clock.set(Date.UTC(2024, 5, 5, 3))
  await treasuryYear(2024, 'nominal', c.opts)
  assert.equal(calls, 2)
})

test('treasuryYear fetches again when the cache file has the wrong shape', async () => {
  for (const [kind, body] of [['nominal', JSON.stringify([{ day: '2023-06-05', m3: '5', y2: 4, y10: 3 }])], ['real', JSON.stringify([{ day: '2023-06-05' }])], ['nominal', '{}']] as const) {
    let calls = 0
    setHttp(async () => (calls++, reply(xml(nom('2023-06-05', '5', '4', '3'), real('2023-06-05', '1.5')))))
    const c = fakeCache()
    c.m.set(`treasury-${kind}-2023`, { savedAt: Date.UTC(2024, 5, 4), body })
    await treasuryYear(2023, kind as 'nominal', c.opts)
    assert.equal(calls, 1, body)
  }
})

test('entries that never close do not hang', async () => {
  const at = performance.now()
  for (const s of ['<m:properties>', '<m:properties><d:NEW_DATE>2026-01-02</d:NEW_DATE>' + '<d:BC_2YEAR '.repeat(60_000) + '</m:properties>']) {
    setHttp(async () => reply('<feed>' + s.repeat(s.length < 20 ? 70_000 : 1)))
    await treasuryYear(2026, 'nominal', fakeCache().opts)
  }
  assert.ok(performance.now() - at < 5000)
})
