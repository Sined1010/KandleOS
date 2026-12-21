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

test('qrReader: once the built-in reader did not answer in time, the next frames do not wait for it again', async () => {
  const read = qrReader(() => new Promise<string[]>(() => {}), () => null, () => 0, 100)
  await read()
  const t0 = performance.now()
  await read()
  assert.ok(performance.now() - t0 < 60)
})

test('qrReader: a slow built-in reader still delivers its code, but not one from long ago', async () => {
  let t = 0
  const read = qrReader(() => new Promise((ok) => setTimeout(() => ok(['kandleos:slow']), 60)), () => null, () => t, 20)
  assert.equal(await read(), null)
  await new Promise((ok) => setTimeout(ok, 70))
  assert.equal(await read(), 'kandleos:slow')
  // Paused meanwhile ("scan again" comes much later): the old answer is not the code in front of the camera now.
  const later = qrReader(() => new Promise((ok) => setTimeout(() => ok(['kandleos:old']), 60)), () => null, () => t, 20)
  await later()
  await new Promise((ok) => setTimeout(ok, 70))
  t = 5000
  assert.equal(await later(), null)
})
