import { test } from 'node:test'
import assert from 'node:assert/strict'
import { secCache } from './secCache.ts'
import type { Files } from './storeFile.ts'

const memFiles = (): Files & { disk: Map<string, string> } => {
  const disk = new Map<string, string>()
  return {
    disk,
    read: async (p) => disk.get(p) ?? null,
    write: async (p, s) => void disk.set(p, s),
    rename: async (a, b) => {
      disk.set(b, disk.get(a)!)
      disk.delete(a)
    },
    list: async (d) => [...new Set([...disk.keys()].filter((p) => p.startsWith(d + '/')).map((p) => p.slice(d.length + 1).split('/')[0]))],
    remove: async (p) => void disk.delete(p)
  }
}

test('secCache keeps the body with the time it was saved, under sec/', async () => {
  const f = memFiles()
  let now = 5
  const c = secCache(f, () => now)
  assert.equal(await c.read('tickers'), null)
  await c.write('tickers', '{"a":1}')
  now = 9
  assert.deepEqual(await c.read('tickers'), { savedAt: 5, body: '{"a":1}' })
  assert.deepEqual([...f.disk.keys()], ['sec/tickers.json'])
})

test('secCache reads a damaged file as missing', async () => {
  const f = memFiles()
  const c = secCache(f)
  for (const text of ['not json', '{"savedAt":"x","body":"y"}', '{"savedAt":1}']) {
    f.disk.set('sec/k.json', text)
    assert.equal(await c.read('k'), null, text)
  }
  f.read = async () => {
    throw new Error('io')
  }
  assert.equal(await c.read('k'), null)
})
