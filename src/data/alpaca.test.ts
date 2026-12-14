import { test, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import { alpacaSplitFactor, useAlpacaKeyStore } from './alpaca.ts'
import { fetchHttp, setHttp } from './http.ts'
import { setLang } from '../shared/i18n.ts'

setLang('de')
useAlpacaKeyStore(() => ({ id: 'PKABCDEFGHIJ1234567890', secret: 'abcdefghij1234567890abcdefghij1234567890' }), async () => {})
afterEach(() => setHttp(fetchHttp))

const reply = (body: unknown) => ({ status: 200, ok: true, json: async () => body, text: async () => '', setCookies: [] })
const bar = (c: number) => ({ NVDA: [{ t: '2024-06-03T04:00:00Z', o: c, h: c, l: c, c, v: 1 }] })

test('alpacaSplitFactor is raw close over split-adjusted close', async () => {
  setHttp(async (url) => reply({ bars: url.includes('adjustment=raw') ? bar(1150) : bar(115) }))
  assert.equal(await alpacaSplitFactor('NVDA', '2024-06-03'), 10)
})

test('alpacaSplitFactor without a bar is a gap', async () => {
  setHttp(async () => reply({ bars: {} }))
  assert.deepEqual(await alpacaSplitFactor('NVDA', '2024-06-03'), { what: 'Splits', reason: 'Splits nicht bekannt' })
})

test('alpacaSplitFactor names a failed request with the neutral text, never the raw error', async () => {
  setHttp(async () => { throw new Error('Alpaca HTTP 503') })
  assert.deepEqual(await alpacaSplitFactor('NVDA', '2024-06-03'), { what: 'Splits', reason: 'Quelle hat nicht geantwortet' })
})
