import { test, beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import type { Files } from './storeFile.ts'
import type { NewAnalysis } from '../main/analysisRun.ts'
import type { Call } from './remote.ts'
import { createOwnStore } from './ownStore.ts'
import { afterHello, setOwnRunning } from './ownGate.ts'
import { resetTransfer, transfer } from './transfer.ts'

beforeEach(() => resetTransfer())

const MIN = 60 * 1000

function memFiles() {
  const disk = new Map<string, string>()
  const f: Files & { disk: Map<string, string> } = {
    disk,
    read: async (p) => disk.get(p) ?? null,
    write: async (p, s) => void disk.set(p, s),
    rename: async (a, b) => {
      const s = disk.get(a)
      if (s === undefined) throw new Error('missing ' + a)
      disk.delete(a)
      disk.set(b, s)
    },
    remove: async (p) => void disk.delete(p)
  }
  return f
}

const run = (i: number, over: Record<string, unknown> = {}): NewAnalysis =>
  ({ format: 1, method: 'technical', id: `2026-01-${String(i).padStart(2, '0')}_${i}`, symbols: ['AAPL'], report: 'r', check: { untagged: 0, mismatched: 0 }, sheet: { method: 'technical', lang: 'de', notes: [], facts: [], gaps: [] }, asOf: 1, createdAt: 1, model: 'm', provider: 'anthropic', ...over }) as unknown as NewAnalysis

type Batch = { runs: NewAnalysis[]; books?: Record<string, string> }
/** A PC that keeps every run it gets and answers its book text; `over` replaces single ops. */
function fakePc(over: Record<string, (args: unknown) => unknown> = {}) {
  const calls: { op: string; args: unknown }[] = []
  const ops: Record<string, (args: unknown) => unknown> = {
    'analysis.import': (b) => ({ kept: (b as Batch).runs.map((r) => r.id), refused: [], lines: 0 }),
    'analysis.bookText': (k) => `PC-${k}\n`,
    ...over
  }
  const call: Call = async (op, args) => {
    calls.push({ op, args })
    const fn = ops[op]
    if (!fn) throw new Error('unknown-op')
    return fn(args)
  }
  const ofOp = (op: string) => calls.filter((c) => c.op === op)
  return { call, calls, ofOp }
}

async function setup(n: number) {
  const f = memFiles()
  const clock = { t: 10_000_000 }
  const s = createOwnStore(f, () => clock.t)
  for (let i = 1; i <= n; i++) await s.saveRun(run(i))
  return { f, s, clock }
}

/** Own book lines straight into the outbox, as the store's book would append them. */
function addOwn(f: { disk: Map<string, string> }, kind: 'live' | 'test', text: string) {
  const o = JSON.parse(f.disk.get('ai/outbox.json') ?? '{"runs":[],"books":{"live":"","test":""},"copyAt":null}')
  o.books[kind] += text
  f.disk.set('ai/outbox.json', JSON.stringify(o))
}

test('23 runs go in 3 calls of at most 10, the book lines with the last (after their runs); the outbox is empty, the copies are set', async () => {
  const { f, s } = await setup(23)
  addOwn(f, 'live', '{"own":1}\n')
  const pc = fakePc()
  const r = await transfer(pc.call, s)
  const imports = pc.ofOp('analysis.import').map((c) => c.args as Batch)
  assert.deepEqual(imports.map((b) => b.runs.length), [10, 10, 3])
  assert.deepEqual(imports[0].books, {})
  assert.deepEqual(imports[1].books, {})
  assert.deepEqual(imports[2].books, { live: '{"own":1}\n' })
  assert.equal(pc.ofOp('analysis.bookText').length, 6)
  assert.deepEqual(await s.pending(), { runs: [], books: { live: '', test: '' } })
  assert.equal(f.disk.get('ai/pc-book-live.txt'), 'PC-live\n')
  assert.equal(f.disk.get('ai/pc-book-test.txt'), 'PC-test\n')
  assert.equal(await s.copyAge(), 0)
  assert.deepEqual(r, { sent: 23, kept: 23, refused: 0, skipped: 0 })
})

test('kept 8, refused 1, one not named: only the one not named stays; the refused one is still listed', async () => {
  const { s } = await setup(10)
  const ids = (await s.pending()).runs.map((a) => a.id)
  const pc = fakePc({ 'analysis.import': () => ({ kept: ids.slice(0, 8), refused: [ids[8]], lines: 0 }) })
  const r = await transfer(pc.call, s)
  assert.deepEqual((await s.pending()).runs.map((a) => a.id), [ids[9]])
  assert.ok((await s.list('AAPL')).some((a) => a.id === ids[8]))
  assert.deepEqual(r, { sent: 10, kept: 8, refused: 1, skipped: 0 })
})

test('ids the PC names that were not in the call are not removed', async () => {
  const { s } = await setup(11)
  const ids = (await s.pending()).runs.map((a) => a.id)
  // Claims every id at once: the second group must survive the first call.
  const pc = fakePc({ 'analysis.import': () => ({ kept: ids, refused: [], lines: 0 }), 'analysis.bookText': () => { throw new Error('offline') } })
  await transfer(pc.call, s)
  assert.equal(await s.outboxCount(), 1)
})

for (const msg of ['unknown-op', 'offline']) {
  test(`import throws ${msg}: nothing deleted, no second try`, async () => {
    const { f, s } = await setup(12)
    addOwn(f, 'test', '{"own":2}\n')
    const before = await s.pending()
    const pc = fakePc({ 'analysis.import': () => { throw new Error(msg) } })
    const r = await transfer(pc.call, s)
    assert.equal(pc.calls.length, 1)
    assert.deepEqual(await s.pending(), before)
    assert.equal(r.sent, 0)
  })
}

test('a release PC (unknown-op) is not asked again for 30 minutes; offline is asked again next time', async () => {
  const { s } = await setup(3)
  const pc = fakePc({ 'analysis.import': () => { throw new Error('unknown-op') } })
  await transfer(pc.call, s, 0)
  await transfer(pc.call, s, 10 * MIN)
  await transfer(pc.call, s, 30 * MIN)
  assert.equal(pc.calls.length, 1)
  await transfer(pc.call, s, 31 * MIN)
  assert.equal(pc.calls.length, 2)
  const off = fakePc({ 'analysis.import': () => { throw new Error('offline') } })
  await transfer(off.call, s, 100 * MIN)
  await transfer(off.call, s, 101 * MIN)
  assert.equal(off.calls.length, 2)
})

test('an empty outbox and a release PC: the copy is not asked for again for 30 minutes', async () => {
  const { s } = await setup(0)
  const pc = fakePc({ 'analysis.bookText': () => { throw new Error('unknown-op') } })
  await transfer(pc.call, s, 200 * MIN)
  await transfer(pc.call, s, 210 * MIN)
  assert.equal(pc.calls.length, 1)
})

test('a run and an own line added while the import is under way stay in the outbox', async () => {
  const { f, s } = await setup(2)
  addOwn(f, 'live', '{"own":1}\n')
  const late = run(29)
  const pc = fakePc({
    'analysis.import': async (b) => {
      await s.saveRun(late)
      addOwn(f, 'live', '{"late":1}\n')
      return { kept: (b as Batch).runs.map((r) => r.id), refused: [], lines: 1 }
    }
  })
  await transfer(pc.call, s)
  assert.deepEqual(await s.pending(), { runs: [late], books: { live: '{"late":1}\n', test: '' } })
})

test('the first call confirmed, the second throws: only the second call\'s runs stay', async () => {
  const { s } = await setup(12)
  let n = 0
  const pc = fakePc({
    'analysis.import': (b) => {
      if (++n === 2) throw new Error('offline')
      return { kept: (b as Batch).runs.map((r) => r.id), refused: [], lines: 0 }
    }
  })
  await transfer(pc.call, s)
  const second = (pc.ofOp('analysis.import')[1].args as Batch).runs.map((r) => r.id)
  assert.equal(second.length, 2)
  assert.deepEqual((await s.pending()).runs.map((a) => a.id), second)
})

test('a malformed import reply counts as a failure: nothing deleted', async () => {
  const { s } = await setup(3)
  const pc = fakePc({ 'analysis.import': () => ({ kept: 'all' }) })
  await transfer(pc.call, s)
  assert.equal(await s.outboxCount(), 3)
  assert.equal(pc.ofOp('analysis.bookText').length, 0)
})

test('import works, bookText throws: runs leave, own lines and the old copy stay', async () => {
  const { f, s, clock } = await setup(3)
  await s.confirmSent([], { live: '', test: '' }, { live: 'OLD-live\n', test: 'OLD-test\n' })
  addOwn(f, 'live', '{"own":3}\n')
  clock.t += 5 * MIN
  const pc = fakePc({ 'analysis.bookText': (k) => { if (k === 'test') throw new Error('offline'); return 'NEW' } })
  await transfer(pc.call, s)
  assert.deepEqual(await s.pending(), { runs: [], books: { live: '{"own":3}\n', test: '' } })
  assert.equal(f.disk.get('ai/pc-book-live.txt'), 'OLD-live\n')
  assert.equal(f.disk.get('ai/pc-book-test.txt'), 'OLD-test\n')
  assert.equal(await s.copyAge(), 5 * MIN)
})

test('empty outbox: a copy 10 minutes old is kept, one 31 minutes old is fetched again', async () => {
  const { f, s, clock } = await setup(0)
  await s.confirmSent([], { live: '', test: '' }, { live: 'OLD', test: 'OLD' })
  clock.t += 10 * MIN
  const pc = fakePc()
  await transfer(pc.call, s)
  assert.equal(pc.calls.length, 0)
  clock.t += 21 * MIN
  await transfer(pc.call, s)
  assert.deepEqual(pc.calls.map((c) => c.op), ['analysis.bookText', 'analysis.bookText'])
  assert.equal(f.disk.get('ai/pc-book-live.txt'), 'PC-live\n')
  assert.equal(await s.copyAge(), 0)
})

test('empty outbox and no copy yet: fetched; one bookText failing writes nothing', async () => {
  const { f, s } = await setup(0)
  const bad = fakePc({ 'analysis.bookText': (k) => { if (k === 'test') throw new Error('offline'); return 'X' } })
  await transfer(bad.call, s)
  assert.equal(f.disk.get('ai/pc-book-live.txt'), undefined)
  assert.equal(await s.copyAge(), null)
  await transfer(fakePc().call, s)
  assert.equal(f.disk.get('ai/pc-book-test.txt'), 'PC-test\n')
})

test('two transfers at once send once', async () => {
  const { s } = await setup(5)
  const pc = fakePc()
  await Promise.all([transfer(pc.call, s), transfer(pc.call, s)])
  assert.equal(pc.ofOp('analysis.import').length, 1)
  assert.equal(await s.outboxCount(), 0)
})

const json = (v: unknown) => new TextEncoder().encode(JSON.stringify(v)).length
const MB = 1024 * 1024

test('a run larger than one call stays in the outbox and is reported; the others go', async () => {
  const { s } = await setup(2)
  await s.saveRun(run(9, { report: 'x'.repeat(3 * MB + 10) }))
  const pc = fakePc()
  const r = await transfer(pc.call, s)
  assert.deepEqual((await s.pending()).runs.map((a) => a.id), ['2026-01-09_9'])
  assert.deepEqual(r, { sent: 2, kept: 2, refused: 0, skipped: 1 })
  // Not tried again on the next round either.
  const again = fakePc()
  await transfer(again.call, s)
  assert.equal(again.ofOp('analysis.import').length, 0)
})

test('runs that are large together are split so each call stays within 3 MB', async () => {
  const { s } = await setup(0)
  for (let i = 1; i <= 4; i++) await s.saveRun(run(i, { report: 'ü'.repeat(0.6 * MB) }))
  const pc = fakePc()
  await transfer(pc.call, s)
  const imports = pc.ofOp('analysis.import')
  assert.ok(imports.length >= 2)
  for (const c of imports) assert.ok(json(c.args) <= 3 * MB)
  assert.equal(await s.outboxCount(), 0)
})

test('a book text over 2 MB is not sent (the PC would refuse the whole call); the runs still go', async () => {
  const { f, s } = await setup(2)
  const big = 'a'.repeat(2 * MB + 1) + '\n'
  addOwn(f, 'live', big)
  const pc = fakePc()
  const r = await transfer(pc.call, s)
  assert.deepEqual((pc.ofOp('analysis.import')[0].args as Batch).books, {})
  assert.deepEqual(await s.pending(), { runs: [], books: { live: big, test: '' } })
  assert.equal(r.skipped, 1)
})

test('two book texts too large for one call go in their own calls', async () => {
  const { f, s } = await setup(1)
  const live = 'l'.repeat(1.8 * MB) + '\n'
  const testText = 't'.repeat(1.8 * MB) + '\n'
  addOwn(f, 'live', live)
  addOwn(f, 'test', testText)
  const pc = fakePc()
  await transfer(pc.call, s)
  const imports = pc.ofOp('analysis.import').map((c) => c.args as Batch)
  assert.equal(imports.length, 2)
  for (const b of imports) assert.ok(json(b) <= 3 * MB)
  assert.deepEqual(await s.pending(), { runs: [], books: { live: '', test: '' } })
})

test('afterHello: a release phone never transfers; a failing transfer does not throw', async () => {
  let n = 0
  await afterHello(async () => false, async () => void n++)
  assert.equal(n, 0)
  await afterHello(async () => true, async () => void n++)
  assert.equal(n, 1)
  await afterHello(async () => true, async () => { throw new Error('offline') })
  await afterHello(async () => { throw new Error('no plugin') }, async () => void n++)
  assert.equal(n, 1)
})

test('while an own run is under way nothing is sent (its line may be there before its run); afterwards all of it goes', async () => {
  const { f, s } = await setup(2)
  addOwn(f, 'test', '{"own":1}\n')
  const pc = fakePc()
  setOwnRunning(true)
  try {
    await transfer(pc.call, s)
  } finally {
    setOwnRunning(false)
  }
  assert.equal(pc.ofOp('analysis.import').length, 0)
  assert.equal(await s.outboxCount(), 2)
  await transfer(pc.call, s)
  assert.equal(pc.ofOp('analysis.import').length, 1)
  assert.deepEqual(await s.pending(), { runs: [], books: { live: '', test: '' } })
})

test('an own book line with the rates part reaches the PC unchanged', async () => {
  const { f, s } = await setup(1)
  const line = JSON.stringify({ entry: { id: '2026-01-01_1', basis: { methods: ['technical', 'risk', 'scenarios'], parts: ['candles', 'benchmark', 'rates'], version: 2 } } }) + '\n'
  addOwn(f, 'test', line)
  const pc = fakePc()
  await transfer(pc.call, s)
  assert.deepEqual(pc.ofOp('analysis.import').map((c) => (c.args as Batch).books), [{ test: line }])
})
