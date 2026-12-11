import { test } from 'node:test'
import assert from 'node:assert/strict'
import { setHttp } from './http.ts'
import { binanceDaily } from './binance.ts'

const reply = (status: number, body: unknown) => ({ status, ok: status < 300, json: async () => body, text: async () => '', setCookies: [] })

test('binanceDaily asks klines with interval 1d', async () => {
  let asked = ''
  setHttp(async (url) => {
    asked = url
    return reply(200, [[1700000000000, '1', '2', '0.5', '1.5', '3']])
  })
  const c = await binanceDaily('ETHUSDT', 400)
  assert.equal(asked, 'https://api.binance.com/api/v3/klines?symbol=ETHUSDT&interval=1d&limit=400')
  assert.deepEqual(c, [{ time: 1700000000, open: 1, high: 2, low: 0.5, close: 1.5, volume: 3 }])
})

test('binanceDaily names the symbol when Binance refuses it', async () => {
  setHttp(async () => reply(400, {}))
  await assert.rejects(binanceDaily('ETHUSDT', 400), /ETHUSDT/)
})
