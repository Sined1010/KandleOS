import test from 'node:test'
import assert from 'node:assert/strict'
import { qrReader } from './qrReader.ts'

const CODE = 'kandleos:abc'

test('qrReader: where the built-in reader fails (no Google services) the fallback reads that frame; one hiccup does not drop it', async () => {
  let works = false
  let fallback = 0
  const read = qrReader(async () => { if (!works) throw new Error('service unavailable'); return [CODE] }, () => (fallback++, CODE), () => 0)
  assert.equal(await read(), CODE)
  assert.equal(fallback, 1)
  works = true
  assert.equal(await read(), CODE)
  assert.equal(fallback, 1)
})

test('qrReader: a built-in reader that stays silent gets the fallback beside it after five seconds', async () => {
  let now = 0
  let fallback = 0
  const read = qrReader(async () => [], () => (fallback++, CODE), () => now)
  assert.equal(await read(), null)
  now = 4900
  assert.equal(await read(), null)
  assert.equal(fallback, 0)
  now = 5000
  assert.equal(await read(), CODE)
})

test('qrReader: only a KandleOS code counts, and without a built-in reader the fallback reads alone', async () => {
  assert.equal(await qrReader(async () => ['https://x', CODE], () => null, () => 0)(), CODE)
  assert.equal(await qrReader(null, () => CODE, () => 0)(), CODE)
  assert.equal(await qrReader(null, () => 'https://x', () => 0)(), null)
})

test('qrReader: a built-in reader that never answers does not hold up the fallback, and is not asked again meanwhile', async () => {
  let asked = 0
  const read = qrReader(() => (asked++, new Promise<string[]>(() => {})), () => CODE, () => 0, 5)
  assert.equal(await read(), CODE)
  assert.equal(await read(), CODE)
  assert.equal(asked, 1)
})
