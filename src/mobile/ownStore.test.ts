import test from 'node:test'
import assert from 'node:assert/strict'
import type { Files } from './storeFile.ts'
import type { NewAnalysis } from '../main/analysisRun.ts'
import type { BookEntry } from '../shared/analysis/book.ts'
import type { PcSide } from './ownBook.ts'
import { createOwnStore, keyOf } from './ownStore.ts'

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
    list: async (d) => [...new Set([...disk.keys()].filter((p) => p.startsWith(d + '/')).map((p) => p.slice(d.length + 1).split('/')[0]))],
    // As on the phone: deleting what is not there is an error.
    remove: async (p) => {
      if (!disk.delete(p)) throw new Error('missing ' + p)
    }
  }
  return f
}

/** The same files, killed in change number `n + 1`: every later call fails, as nothing runs after a kill. A write killed on the way leaves half a file. */
function dying(f: Files, n: number): Files {
  let left = n
  let dead = false
  const alive = <A extends unknown[], T>(fn: (...a: A) => Promise<T>) => async (...a: A) => {
    if (dead) throw new Error('killed')
    return fn(...a)
  }
  const step = <A extends unknown[]>(fn: (...a: A) => Promise<void>, torn = async (..._: A) => {}) =>
    alive(async (...a: A) => {
      if (left-- > 0) return fn(...a)
      dead = true
      await torn(...a)
      throw new Error('killed')
    })
  const [remove, rename] = [step(f.remove), step(f.rename)]
  return {
    read: alive(f.read),
    list: alive(f.list),
    write: step(f.write, (p, s) => f.write(p, s.slice(0, s.length / 2))),
    // As Android renames: a kill may fall between deleting the old file and the rename.
    rename: async (a, b) => {
      if ((await f.read(b)) !== null) await remove(b)
      await rename(a, b)
    },
    remove
  }
}

const run = (id: string, over: Record<string, unknown> = {}): NewAnalysis =>
  ({ format: 1, method: 'technical', id, symbols: ['AAPL'], report: 'r', check: { untagged: 0, mismatched: 0 }, sheet: { method: 'technical', lang: 'de', notes: [], facts: [], gaps: [] }, asOf: 1, createdAt: 1, model: 'm', provider: 'anthropic', ...over }) as unknown as NewAnalysis
const entry = (k: number): BookEntry => ({
  id: `2026-11-0${k}_${k}`, book: 'live', symbol: 'AAPL', asOf: 1000 + k, decidedAt: 2000 + k, baseTime: 1000 + k,
  timeZone: 'America/New_York', rating: 'Buy', draft: null, horizon: 'MEDIUM', reason: 'because', provider: 'anthropic',
  model: 'm', source: 'yahoo', bench: null, benchSource: null, basis: { methods: ['technical'], parts: ['a'], version: 1 }, appVersion: '0.4.0'
})
const line = (k: number) => JSON.stringify({ entry: entry(k) }) + '\n'
const rated = (k: number) => run(entry(k).id)
const ids = (xs: { id: string }[]) => xs.map((x) => x.id)
const ALONE: PcSide = { pcId: null, refused: new Set(), taken: new Set() }
const booked = async (s: ReturnType<typeof createOwnStore>) => ids((await s.book('live').view(ALONE)).entries)
const FOLDER = '12345678-1234-1234-1234-123456789abc'

test('60 runs of one value: all kept, 20 listed newest first, a start is never refused', async () => {
  const s = createOwnStore(memFiles())
  const all = Array.from({ length: 60 }, (_, i) => `2026-${i < 30 ? '01' : '02'}-01_${100 + i}`)
  for (const id of all) assert.equal(await s.saveRun(run(id), null), true)
  assert.deepEqual(ids(await s.list('AAPL')), all.slice(40).reverse())
  assert.equal((await s.list('AAPL', Infinity)).length, 60)
  assert.deepEqual(ids(await s.ownIds()).sort(), all)
  assert.equal((await s.saved('AAPL', all[0], null))?.report, 'r')
  assert.equal(await s.saved('AAPL', 'nope', null), null)
})

test('runs of a folder have their own key; own ones are marked in the list, restored ones not', async () => {
  const s = createOwnStore(memFiles())
  const inFolder = run('2026-02-01_1', { folderId: FOLDER })
  await s.saveRun(inFolder, null)
  await s.saveRun(run('2026-02-02_2'), null, 'backup')
  await s.saveRun(run('2026-02-03_3'), null)
  assert.equal(keyOf(inFolder), `_folder-${FOLDER}`)
  assert.deepEqual(ids(await s.list(keyOf(inFolder))), ['2026-02-01_1'])
  assert.deepEqual((await s.list('AAPL')).map((a) => [a.id, a.from]), [['2026-02-03_3', 'phone'], ['2026-02-02_2', undefined]])
  const known = (await s.ownIds()).sort((a, b) => (a.id < b.id ? -1 : 1))
  assert.deepEqual(known, [
    { key: `_folder-${FOLDER}`, id: '2026-02-01_1', origin: 'own' },
    { key: 'AAPL', id: '2026-02-02_2', origin: 'backup' },
    { key: 'AAPL', id: '2026-02-03_3', origin: 'own' }
  ])
  assert.equal((await s.readRun('AAPL', '2026-02-02_2'))?.id, '2026-02-02_2')
  assert.equal(await s.readRun('AAPL', '2026-02-01_1'), null)
})

test('killed after the run file: the book line is there after the restart; killed before it: neither is', async () => {
  let both = 0
  for (let n = 0; ; n++) {
    const f = memFiles()
    // An earlier run, so every file is there already in some of the steps.
    await createOwnStore(f).saveRun(rated(1), entry(1))
    const done = await createOwnStore(dying(f, n)).saveRun(rated(2), entry(2)).then(() => true, () => false)
    const s = createOwnStore(f)
    const listed = ids(await s.list('AAPL')).includes(entry(2).id)
    assert.equal((await booked(s)).includes(entry(2).id), listed, `killed after ${n} steps`)
    if (done) assert.ok(listed, `said saved, killed after ${n} steps`)
    if (listed) both++
    assert.deepEqual([ids(await s.list('AAPL')).at(-1), (await booked(s))[0]], [entry(1).id, entry(1).id])
    assert.equal(f.disk.has('ai/pending.json'), false)
    if (done && n > 20) break
  }
  assert.ok(both > 0)
})

test('killed twice in a row, wherever: what was there after the first kill is there after the second, run and line together', async () => {
  const state = async (f: Files) => {
    const s = createOwnStore(f)
    return { runs: ids(await s.list('AAPL')).sort(), lines: (await booked(s)).sort() }
  }
  const save = (f: Files, n: number, k: number) => createOwnStore(dying(f, n)).saveRun(rated(k), entry(k)).then(() => true, () => false)
  for (const before of [0, 1])
    for (let n = 0; n < 16; n++)
      for (let m = 0; m < 24; m++) {
        const f = memFiles()
        if (before) await createOwnStore(f).saveRun(rated(1), entry(1))
        const first = await save(f, n, 2)
        // Seen on a copy of the disk: looking at it would already repair it.
        const copy = memFiles()
        for (const [p, s] of f.disk) copy.disk.set(p, s)
        const seen = await state(copy)
        await save(f, m, 3)
        const after = await state(f)
        const at = `before ${before}, killed after ${n} and ${m} steps`
        assert.deepEqual(after.runs, after.lines, at)
        for (const id of seen.runs) assert.ok(after.runs.includes(id), at)
        if (before) assert.ok(after.runs.includes(entry(1).id), at)
        if (first) assert.ok(after.runs.includes(entry(2).id), at)
      }
})

test('only the rename of the run fails: it is rescued at once and reported as saved; a lasting failure gives the first error', async () => {
  const f = memFiles()
  let fails = 1
  const s = createOwnStore({ ...f, rename: async (a, b) => (b.startsWith('ai/runs/') && fails-- > 0 ? Promise.reject(new Error(`rename failed, ${fails} left`)) : f.rename(a, b)) })
  assert.equal(await s.saveRun(rated(1), entry(1)), true)
  assert.deepEqual([ids(await s.list('AAPL')), await booked(s)], [[entry(1).id], [entry(1).id]])
  assert.equal(f.disk.has('ai/pending.json'), false)
  fails = 2
  await assert.rejects(s.saveRun(rated(2), entry(2)), /rename failed, 1 left/)
})

test('list: no readable run and a read error is an error, not an empty list; a readable one is still shown', async () => {
  const f = memFiles()
  await createOwnStore(f).saveRun(run('2026-01-01_1'), null)
  await createOwnStore(f).saveRun(run('2026-01-02_2'), null)
  let bad = /_\d\.json$/
  const s = createOwnStore({ ...f, read: async (p) => (bad.test(p) ? Promise.reject(new Error('io')) : f.read(p)) })
  await assert.rejects(s.list('AAPL'), /io/)
  bad = /_2\.json$/
  assert.deepEqual(ids(await s.list('AAPL')), ['2026-01-01_1'])
  // Broken is not unreadable: it is left out as before.
  f.disk.set('ai/runs/AAPL/2026-01-01_1.json', '{broken')
  bad = /none/
  f.disk.set('ai/runs/AAPL/2026-01-02_2.json', '{broken')
  assert.deepEqual(await s.list('AAPL'), [])
})

test('killed between writing and renaming a run without a book line: the paid run is there after the restart', async () => {
  const f = memFiles()
  await assert.rejects(createOwnStore({ ...f, rename: async (a, b) => (b.startsWith('ai/runs/') ? Promise.reject(new Error('killed')) : f.rename(a, b)) }).saveRun(run('2026-01-01_1'), null))
  assert.deepEqual(ids(await createOwnStore(f).list('AAPL')), ['2026-01-01_1'])
})

test('a failed book line, then a second run: both runs have their line', async () => {
  const f = memFiles()
  let full = true
  const s = createOwnStore({ ...f, write: async (p, t) => (full && p.startsWith('ai/book-') ? Promise.reject(new Error('disk full')) : f.write(p, t)) })
  assert.equal(await s.saveRun(rated(1), entry(1)), true)
  assert.deepEqual(await booked(s), [])
  // Still failing: the second run is safe too and pushes nothing out.
  assert.equal(await s.saveRun(rated(2), entry(2)), true)
  full = false
  assert.equal(await s.saveRun(rated(3), entry(3)), true)
  assert.deepEqual(await booked(s), [entry(1).id, entry(2).id, entry(3).id])
  assert.equal(f.disk.has('ai/pending.json'), false)
})

test('a failing run write rejects saveRun and leaves no book line', async () => {
  const f = memFiles()
  let full = true
  const s = createOwnStore({ ...f, write: async (p, t) => (full && p.startsWith('ai/runs/') ? Promise.reject(new Error('disk full')) : f.write(p, t)) })
  await assert.rejects(s.saveRun(rated(1), entry(1)), /disk full/)
  assert.deepEqual([await s.list('AAPL'), await booked(s)], [[], []])
  full = false
  assert.equal(await s.saveRun(rated(2), entry(2)), true)
  assert.deepEqual([ids(await s.list('AAPL')), await booked(s)], [[entry(2).id], [entry(2).id]])
})

test('the same id is saved once, also with another origin', async () => {
  const s = createOwnStore(memFiles())
  assert.equal(await s.saveRun(run('2026-01-01_1'), null), true)
  assert.equal(await s.saveRun(run('2026-01-01_1', { report: 'other' }), null), false)
  assert.equal(await s.saveRun(run('2026-01-01_1', { report: 'other' }), null, 'backup'), false)
  assert.equal(await s.saveRun(run('2026-01-02_2'), null, 'backup'), true)
  assert.equal(await s.saveRun(run('2026-01-02_2'), null), false)
  assert.deepEqual((await s.list('AAPL')).map((a) => a.report), ['r', 'r'])
})

test('a file from outside cannot name its own path: a malformed restored run is not written', async () => {
  const f = memFiles()
  const s = createOwnStore(f)
  assert.equal(await s.saveRun(run('../../store'), null, 'backup'), false)
  assert.equal(await s.saveRun(run('2026-01-01_1', { folderId: '/../../x' }), null, 'backup'), false)
  assert.equal(f.disk.size, 0)
})

test('sent notes are kept per PC; a new PC starts empty', async () => {
  const f = memFiles()
  const s = createOwnStore(f)
  const no = { why: 'full', app: '1.2.0', at: 5 }
  await s.noteSent('A', { runs: { r1: { ok: true }, r2: no }, entries: {} })
  await s.noteSent('A', { runs: { r2: { ok: true } }, entries: { r1: no } })
  await s.noteSent('B', { runs: { r3: { ok: true } }, entries: {} })
  const again = createOwnStore(f)
  assert.deepEqual(await again.sent('A'), { runs: { r1: { ok: true }, r2: { ok: true } }, entries: { r1: no } })
  assert.deepEqual(await again.sent('B'), { runs: { r3: { ok: true } }, entries: {} })
  assert.deepEqual(await again.sent('C'), { runs: {}, entries: {} })
})

test('unpairing forgets that the PC has a run without an entry, or the results of one; refusals and entries stay noted', async () => {
  const s = createOwnStore(memFiles())
  const no = { why: 'size', app: '1.2.0', at: 5 }
  await s.noteSent('A', { runs: { r1: { ok: true }, r2: { ok: true }, r3: no }, entries: { r1: { ok: true, h: [5] }, r4: no } })
  await s.clearPc()
  assert.deepEqual(await s.sent('A'), { runs: { r1: { ok: true }, r3: no }, entries: { r1: { ok: true }, r4: no } })
})

test('a copy that cannot be deleted at unpairing does not keep the phone from sending the PC again what it may have lost', async () => {
  const f = memFiles()
  const s = createOwnStore(f)
  await s.noteSent('A', { runs: { r1: { ok: true }, r2: { ok: true } }, entries: { r1: { ok: true, h: [5] } } })
  await s.setPcRuns('A', 'AAPL', [run('2026-01-05_5')])
  const remove = f.remove
  f.remove = async (p) => (p.startsWith('ai/pc') ? Promise.reject(new Error('EBUSY')) : remove(p))
  await assert.rejects(s.clearPc(), /EBUSY/)
  assert.deepEqual(await createOwnStore(f).sent('A'), { runs: { r1: { ok: true } }, entries: { r1: { ok: true } } })
  // The next time it goes.
  f.remove = remove
  await s.clearPc()
  assert.deepEqual(await s.pcRuns('A', 'AAPL'), [])
})

test('clearPc removes copies of runs and books, own files stay', async () => {
  const f = memFiles()
  const s = createOwnStore(f)
  await s.saveRun(rated(1), entry(1))
  const own = new Map(f.disk)
  await s.clearPc()
  assert.deepEqual(f.disk, own)
  await s.setPcRuns('A', 'AAPL', [run('2026-01-05_5')])
  await s.setPcRuns('A', 'MSFT', [run('2026-01-06_6', { symbols: ['MSFT'] })])
  await s.book('test').setPc('A', { entries: [{ ...entry(2), book: 'test' }], settled: [], dropped: [], lessons: {} })
  assert.deepEqual(ids(await s.pcRuns('A', 'AAPL')), ['2026-01-05_5'])
  assert.equal((await s.saved('AAPL', '2026-01-05_5', 'A'))?.id, '2026-01-05_5')
  // An answer of the old PC that arrives after the change is not shown for the new one.
  assert.deepEqual(await s.pcRuns('B', 'AAPL'), [])
  for (const other of ['B', null]) assert.equal(await s.saved('AAPL', '2026-01-05_5', other), null)
  // Left by a kill between delete and rename.
  f.disk.set('ai/pc/runs/TSLA.json.tmp', JSON.stringify({ pcId: 'A', runs: [run('2026-01-07_7', { symbols: ['TSLA'] })] }))
  await s.clearPc()
  assert.deepEqual(f.disk, own)
  assert.equal(await s.saved('AAPL', '2026-01-05_5', 'A'), null)
})

test('a PC that sends only its newest runs takes no older copy away; what it no longer has among those goes', async () => {
  const s = createOwnStore(memFiles())
  const r = (n: number) => run(`2026-01-0${n}_${n}`)
  await s.setPcRuns('A', 'AAPL', [r(4), r(3), r(2), r(1)])
  assert.deepEqual(ids(await s.setPcRuns('A', 'AAPL', [r(5), r(3)])), ids([r(5), r(3), r(2), r(1)]))
  assert.deepEqual(ids(await s.pcRuns('A', 'AAPL')), ids([r(5), r(3), r(2), r(1)]))
  // Another PC, or one without any run: nothing of the copy stays.
  assert.deepEqual(ids(await s.setPcRuns('B', 'AAPL', [r(6)])), ids([r(6)]))
  assert.deepEqual(await s.setPcRuns('B', 'AAPL', []), [])
  assert.deepEqual(await s.pcRuns('B', 'AAPL'), [])
})

test('old debug files (outbox.json, runs/<key>.json, pc-book) are taken over once, unsent runs and lines included', async () => {
  const ret = { h: 20, entryTime: entry(1).asOf + 86400, entry: 100, exitTime: entry(1).asOf + 86400 * 21, exit: 103, ret: 3, benchRet: null, excess: null }
  const old = () => {
    const f = memFiles()
    // Run 1 went to the PC (its line is in the PC's book only), run 2 still waited; entry 3 is the PC's own.
    f.disk.set('ai/runs/AAPL.json', JSON.stringify([rated(2), rated(1)]))
    f.disk.set('ai/outbox.json', JSON.stringify({ runs: [rated(2), run('2026-01-09_9', { folderId: FOLDER })], books: { live: line(2), test: '' }, copyAt: 1 }))
    f.disk.set('ai/pc-book-live.txt', line(1) + JSON.stringify({ settled: entry(1).id, s: ret }) + '\n' + line(3))
    return f
  }
  for (let n = 0; ; n++) {
    const f = old()
    const done = await createOwnStore(dying(f, n)).ownIds().then(() => true, () => false)
    const s = createOwnStore(f)
    assert.deepEqual(ids(await s.list('AAPL')), [entry(2).id, entry(1).id], `killed after ${n} steps`)
    assert.deepEqual(ids(await s.list(`_folder-${FOLDER}`)), ['2026-01-09_9'])
    const v = await s.book('live').view(ALONE)
    assert.deepEqual([ids(v.entries).sort(), v.settled.map((x) => x.ret)], [[entry(1).id, entry(2).id], [3]])
    assert.deepEqual([...f.disk.keys()].filter((p) => /outbox|pc-book|runs\/[^/]+\.json/.test(p)), [])
    if (done && n > 40) break
  }
})

test('a broken run file is left out, not deleted', async () => {
  const f = memFiles()
  const s = createOwnStore(f)
  await s.saveRun(run('2026-01-01_1'), null)
  f.disk.set('ai/runs/AAPL/2026-01-02_2.json', '{broken')
  f.disk.set('ai/runs/AAPL/2026-01-03_3.json', JSON.stringify({ format: 1 }))
  assert.deepEqual(ids(await s.list('AAPL', 1)), ['2026-01-01_1'])
  assert.equal(await s.readRun('AAPL', '2026-01-02_2'), null)
  assert.equal(await s.saveRun(run('2026-01-02_2'), null), false)
  assert.equal(f.disk.get('ai/runs/AAPL/2026-01-02_2.json'), '{broken')
})

test('a read error never counts as an empty file: nothing is overwritten and it works again afterwards', async () => {
  const f = memFiles()
  let bad = ''
  const s = createOwnStore({ ...f, read: async (p) => (p === bad ? Promise.reject(new Error('io')) : f.read(p)) })
  await s.saveRun(rated(1), entry(1))
  await s.noteSent('A', { runs: { r1: { ok: true } }, entries: {} })
  const before = new Map(f.disk)
  bad = 'ai/sent.json'
  await assert.rejects(s.noteSent('A', { runs: { r2: { ok: true } }, entries: {} }), /io/)
  bad = 'ai/pending.json'
  await assert.rejects(s.saveRun(rated(2), entry(2)), /io/)
  assert.deepEqual(f.disk, before)
  // The book cannot be read: the paid run is kept, its line waits.
  const later = createOwnStore({ ...f, read: async (p) => (p === bad ? Promise.reject(new Error('io')) : f.read(p)) })
  bad = 'ai/book-live.txt'
  assert.equal(await later.saveRun(rated(2), entry(2)), true)
  assert.equal(f.disk.get('ai/book-live.txt'), before.get('ai/book-live.txt'))
  bad = ''
  await later.saveRun(rated(3), entry(3))
  assert.deepEqual(await booked(later), [entry(1).id, entry(2).id, entry(3).id])
})
