import test from 'node:test'
import assert from 'node:assert/strict'
import { createWindowCalls } from './windowCalls.ts'

function calls(over: { blocked?: () => boolean; paired?: (d: string) => boolean; send?: () => boolean } = {}) {
  const sent: { id: number; op: string; device: string }[] = []
  const c = createWindowCalls({
    send: (m) => {
      if (over.send) return over.send()
      sent.push(m)
      return true
    },
    blocked: over.blocked ?? (() => false),
    paired: over.paired ?? (() => true),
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

test('one unanswered call per phone, also past the time limit; another phone and a reloaded window are not held up', async () => {
  const c = calls()
  await assert.rejects(c.call('sync', null, 'a'), /timeout/)
  await assert.rejects(c.call('sync', null, 'a'), /busy/)
  const other = c.call('sync', null, 'b')
  assert.deepEqual(c.sent.map((m) => m.device), ['a', 'b'])
  c.reply(c.sent[1].id, { ok: true, res: 1 })
  assert.equal(await other, 1)
  // The late answer frees the phone.
  c.reply(c.sent[0].id, { ok: true })
  const again = c.call('sync', null, 'a')
  assert.equal(c.sent.length, 3)
  // The window loaded anew: it answers none of the old ones.
  c.reset()
  await assert.rejects(again, /failed/)
  void c.call('sync', null, 'a').catch(() => {})
  assert.equal(c.sent.length, 4)
})

test('a call the window never got holds the phone up for a while only', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 1_000_000 })
  const c = calls()
  const lost = assert.rejects(c.call('sync', null, 'a'), /timeout/)
  t.mock.timers.tick(30_000)
  await lost
  await assert.rejects(c.call('sync', null, 'a'), /busy/)
  t.mock.timers.tick(40_000)
  const next = c.call('sync', null, 'a')
  // The first one's answer, however late, does not free the second.
  c.reply(c.sent[0].id, { ok: true })
  await assert.rejects(c.call('sync', null, 'a'), /busy/)
  c.reply(c.sent[1].id, { ok: true, res: 7 })
  assert.equal(await next, 7)
})

test('a phone removed meanwhile gets no answer', async () => {
  const gone = new Set<string>()
  const c = calls({ paired: (d) => !gone.has(d) })
  const p = c.call('sync', null, 'a')
  gone.add('a')
  c.reply(c.sent[0].id, { ok: true, res: 'the watchlist' })
  await assert.rejects(p, /removed/)
})
