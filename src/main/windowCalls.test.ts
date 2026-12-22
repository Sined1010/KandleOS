import test from 'node:test'
import assert from 'node:assert/strict'
import { createWindowCalls } from './windowCalls.ts'

function calls(over: { blocked?: () => boolean; send?: () => boolean } = {}) {
  const sent: { id: number; op: string; device: string }[] = []
  const c = createWindowCalls({
    send: (m) => {
      if (over.send) return over.send()
      sent.push(m)
      return true
    },
    blocked: over.blocked ?? (() => false),
    timeoutMs: 20
  })
  return { ...c, sent }
}

test('the window answers a phone, or its error reaches it', async () => {
  const c = calls()
  const ok = c.call('sync', { a: 1 }, 'd1')
  const bad = c.call('sync', null, 'd2')
  const [first, second] = c.sent
  assert.deepEqual([first.op, first.device, second.device], ['sync', 'd1', 'd2'])
  c.reply(second.id, { ok: false, error: 'bad-request' })
  c.reply(first.id, { ok: true, res: 42 })
  assert.equal(await ok, 42)
  await assert.rejects(bad, /bad-request/)
  // Unknown or answered already: nothing happens.
  c.reply(first.id, { ok: true, res: 1 })
  c.reply(999, { ok: true })
})

test('nothing is sent during an import, without a window or for longer than the time limit', async () => {
  const busy = calls({ blocked: () => true })
  await assert.rejects(busy.call('sync', null, 'd'), /importing/)
  assert.equal(busy.sent.length, 0)
  await assert.rejects(calls({ send: () => false }).call('sync', null, 'd'), /unknown-op/)
  await assert.rejects(calls().call('sync', null, 'd'), /timeout/)
})

test('an answer that arrives once an import began is refused: its base would never be saved here', async () => {
  let importing = false
  const c = calls({ blocked: () => importing })
  const p = c.call('sync', null, 'd')
  importing = true
  c.reply(c.sent[0].id, { ok: true, res: 'reply with a new base' })
  await assert.rejects(p, /importing/)
})
