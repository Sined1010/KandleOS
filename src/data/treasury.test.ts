import { test, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import { fetchHttp, setHttp } from './http.ts'
import { setLang } from '../shared/i18n.ts'
import { tenYear } from './treasury.ts'

setLang('de')
afterEach(() => setHttp(fetchHttp))

const row = (d: string, v: string) =>
  `<entry><content><m:properties><d:NEW_DATE m:type="Edm.DateTime">${d}T00:00:00</d:NEW_DATE><d:BC_10YEAR m:type="Edm.Double">${v}</d:BC_10YEAR></m:properties></content></entry>`
const xml = (...r: string[]) => `<feed>${r.join('')}</feed>`
const reply = (body: string, status = 200) => ({ status, ok: status < 300, json: async () => ({}), text: async () => body, setCookies: [] })
// 2024-06-04 16:00 UTC = noon in New York
const JUNE_4 = Date.UTC(2024, 5, 4, 16) / 1000

test('tenYear takes the last day up to the cut-off', async () => {
  setHttp(async () => reply(xml(row('2024-06-03', '4.40'), row('2024-06-04', '4.33'), row('2024-06-05', '4.28'))))
  assert.deepEqual(await tenYear(JUNE_4, '1'), { pct: 4.33, date: '2024-06-04' })
})

test('tenYear sends the app version as User-Agent, as the SEC calls do', async () => {
  const agents: string[] = []
  setHttp(async (_u, init) => (agents.push(init.headers?.['User-Agent'] ?? ''), reply(xml(row('2024-06-04', '4.33')))))
  await tenYear(JUNE_4, '1.2.3')
  assert.deepEqual(agents, ['KandleOS/1.2.3 (contact@example.com)'])
})

test('tenYear asks the month before when the cut-off is before the first trading day', async () => {
  const urls: string[] = []
  setHttp(async (url) => {
    urls.push(url)
    return reply(url.endsWith('202406') ? xml() : xml(row('2024-05-30', '4.55'), row('2024-05-31', '4.50')))
  })
  assert.deepEqual(await tenYear(Date.UTC(2024, 5, 1, 16) / 1000, '1'), { pct: 4.5, date: '2024-05-31' })
  assert.equal(urls.length, 2)
  assert.ok(urls[1].endsWith('=202405'))
})

test('tenYear names a broken answer as a gap', async () => {
  setHttp(async () => reply('not xml'))
  assert.deepEqual(await tenYear(JUNE_4, '1'), { what: 'Zins 10 Jahre', reason: 'Quelle hat nicht geantwortet' })
})

test('tenYear skips a day whose 10-year field is empty (self-closing null), never 0 %', async () => {
  const empty = `<entry><content><m:properties><d:NEW_DATE m:type="Edm.DateTime">2024-06-04T00:00:00</d:NEW_DATE><d:BC_10YEAR m:type="Edm.Double" m:null="true" />\n      <d:BC_20YEAR m:type="Edm.Double">4.50</d:BC_20YEAR></m:properties></content></entry>`
  setHttp(async () => reply(xml(row('2024-06-03', '4.40'), empty)))
  assert.deepEqual(await tenYear(JUNE_4, '1'), { pct: 4.4, date: '2024-06-03' })
  // A blank or zero field is skipped as well.
  setHttp(async () => reply(xml(row('2024-06-02', '4.40'), row('2024-06-03', ' '), row('2024-06-04', '0'))))
  assert.deepEqual(await tenYear(JUNE_4, '1'), { pct: 4.4, date: '2024-06-02' })
})

test('tenYear names a failed request with the neutral text, never the raw error', async () => {
  setHttp(async () => reply('', 503))
  assert.deepEqual(await tenYear(JUNE_4, '1'), { what: 'Zins 10 Jahre', reason: 'Quelle hat nicht geantwortet' })
  setHttp(async () => { throw new Error('getaddrinfo ENOTFOUND C:\\Users\\x') })
  assert.deepEqual(await tenYear(JUNE_4, '1'), { what: 'Zins 10 Jahre', reason: 'Quelle hat nicht geantwortet' })
})
