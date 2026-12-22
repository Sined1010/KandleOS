import test from 'node:test'
import assert from 'node:assert/strict'
import { createSyncGate } from './syncGate.ts'

test('a pause waits for the running sync and lets no new one start until it is over', async () => {
  const g = createSyncGate<number>()
  const log: string[] = []
  let answer!: () => void
  const running = g.run(async () => {
    await new Promise<void>((r) => (answer = r))
    log.push('answer applied')
    return 1
  })
  assert.equal(g.run(async () => 2), running)
  const paused = g.pause().then((resume) => (log.push('paused'), resume))
  await assert.rejects(g.run(async () => 3), /importing/)
  answer()
  const resume = await paused
  assert.deepEqual(log, ['answer applied', 'paused'])
  await assert.rejects(g.run(async () => 4), /importing/)
  resume()
  assert.equal(await g.run(async () => 5), 5)
})

test('a sync that fails neither stops the pause nor the next sync', async () => {
  const g = createSyncGate<number>()
  const failed = assert.rejects(g.run(async () => Promise.reject(new Error('offline'))), /offline/)
  ;(await g.pause())()
  await failed
  assert.equal(await g.run(async () => 1), 1)
})
