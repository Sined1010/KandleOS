import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readdir, rm, utimes, writeFile } from 'node:fs/promises'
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

test('over its limit the oldest answers go; the one just written stays', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'sec-'))
  try {
    for (const [i, k] of ['old', 'mid', 'new'].entries()) {
      await writeFile(join(dir, `${k}.json`), 'x'.repeat(100))
      await utimes(join(dir, `${k}.json`), 1000 + i, 1000 + i)
    }
    const c = fileCache(dir, 250)
    await c.write('now', 'x'.repeat(100))
    assert.deepEqual((await readdir(dir)).sort(), ['new.json', 'now.json'])
    // Also right after a look: a phone may ask for many firms within minutes.
    await utimes(join(dir, 'now.json'), 2000, 2000)
    await c.write('next', 'x'.repeat(100))
    assert.deepEqual((await readdir(dir)).sort(), ['next.json', 'now.json'])
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
