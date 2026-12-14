import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileCache } from './secCache.ts'

test('fileCache writes, reads and answers null for a missing key', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'sec-'))
  try {
    const c = fileCache(join(dir, 'sec'))
    assert.equal(await c.read('tickers'), null)
    await c.write('tickers', '{"a":1}')
    const r = await c.read('tickers')
    assert.equal(r?.body, '{"a":1}')
    assert.ok(Math.abs(Date.now() - r!.savedAt) < 60_000)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
