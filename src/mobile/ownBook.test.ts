import test from 'node:test'
import assert from 'node:assert/strict'
import type { Files } from './storeFile.ts'
import type { BookData, BookEntry, BookSettlement, H } from '../shared/analysis/book.ts'
import type { PcSide } from './ownBook.ts'
import { createOwnStore } from './ownStore.ts'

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
    remove: async (p) => void disk.delete(p)
  }
  return f
}

const entry = (k: number): BookEntry => ({
  id: `2026-11-0${k}_${k}`, book: 'live', symbol: 'AAPL', asOf: 1000 + k, decidedAt: 2000 + k, baseTime: 1000 + k,
  timeZone: 'America/New_York', rating: 'Buy', draft: null, horizon: 'MEDIUM', reason: 'because', provider: 'anthropic',
  model: 'm', source: 'yahoo', bench: null, benchSource: null, basis: { methods: ['technical'], parts: ['a'], version: 2 }, appVersion: '0.4.0'
})
const [e1, e2, e3, e4] = [1, 2, 3, 4].map(entry)
const res = (e: BookEntry, ret: number, h: H = 20): BookSettlement => ({ id: e.id, h, entryTime: e.asOf + 86400, entry: 100, exitTime: e.asOf + 86400 * (h + 1), exit: 100 + ret, ret, benchRet: null, excess: null })
const data = (entries: BookEntry[], over: Partial<BookData> = {}): BookData => ({ entries, settled: [], dropped: [], lessons: {}, ...over })
const lesson = (text: string) => ({ text, model: 'm', writtenAt: 5 })
const side = (pcId: string | null, over: Partial<PcSide> = {}): PcSide => ({ pcId, refused: new Set(), taken: new Set(), ...over })
const ALONE = side(null)
const lines = (...ls: unknown[]) => ls.map((l) => JSON.stringify(l) + '\n').join('')
const ids = (d: { entries: BookEntry[] }) => d.entries.map((e) => e.id)
const rets = (d: BookData) => d.settled.map((s) => [s.id, s.ret])

function setup() {
  const f = memFiles()
  return { f, b: createOwnStore(f).book('live') }
}

test('an entry the PC has counts with the PC result only, also when the phone settled it differently', async () => {
  const { b } = setup()
  assert.equal(await b.add(e1), true)
  await b.forRun(ALONE).book.settle(e1.id, 20, res(e1, 5))
  assert.deepEqual(rets(await b.view(ALONE)), [[e1.id, 5]])
  await b.setPc('A', data([e1]))
  const open = await b.view(side('A'))
  assert.deepEqual([ids(open), open.settled], [[e1.id], []])
  await b.setPc('A', data([e1], { settled: [res(e1, 3)] }))
  assert.deepEqual(rets(await b.view(side('A'))), [[e1.id, 3]])
})

test('after unpairing the PC result of an own entry stays; where the PC had none the phone result counts', async () => {
  const { f, b } = setup()
  await b.add(e1)
  await b.add(e2)
  await b.forRun(ALONE).book.settle(e1.id, 20, res(e1, 5))
  await b.forRun(ALONE).book.settle(e2.id, 20, res(e2, 7))
  await b.setPc('A', data([e1, e2, e3], { settled: [res(e1, 3), res(e3, 9)], lessons: { [e1.id]: lesson('From the PC.') } }))
  await createOwnStore(f).clearPc()
  const v = await createOwnStore(f).book('live').view(ALONE)
  assert.deepEqual(ids(v), [e1.id, e2.id])
  assert.deepEqual(rets(v), [[e1.id, 3], [e2.id, 7]])
  assert.equal(v.lessons[e1.id].text, 'From the PC.')
  // Another PC with another result changes nothing that was kept.
  await b.setPc('B', data([e1], { settled: [res(e1, 4)] }))
  assert.deepEqual(rets(await b.view(ALONE))[0], [e1.id, 3])
})

test('what the PC notes about an entry of the phone comes back with its book, stays after unpairing, and a new PC sets its own', async () => {
  const { b } = setup()
  await b.add(e1)
  await b.forRun(ALONE).book.settle(e1.id, 20, res(e1, 5))
  const there: BookEntry = { ...e1, from: 'phone', gotAt: 9 }
  const byPhone: BookSettlement = { ...res(e1, 5), by: 'phone' }
  await b.setPc('A', data([there], { settled: [byPhone] }))
  for (const [s, settled] of [[side('A'), byPhone], [ALONE, res(e1, 5)]] as const) {
    const v = await b.view(s)
    assert.deepEqual([v.entries, v.settled], [[there], [settled]])
  }
  // The entry is still the PC's while paired, the phone's again without it.
  assert.deepEqual([await b.mine(e1.id, side('A')), await b.mine(e1.id, ALONE)], [false, true])
  // Odd values of an answer never cost the entry.
  await b.setPc('B', { ...data([e2]), entries: [{ ...e2, from: { a: 1 }, gotAt: 'x' }] })
  assert.deepEqual((await b.view(side('B'))).entries, [e2, there])
})

test('a lesson the phone paid for on top of a kept PC result stays readable', async () => {
  const { f, b } = setup()
  await b.add(e1)
  await b.setPc('A', data([e1], { settled: [res(e1, 3)] }))
  await b.forRun(ALONE).book.addLesson(e1.id, 'From the phone.', 'm', 6)
  assert.equal((await createOwnStore(f).book('live').view(ALONE)).lessons[e1.id].text, 'From the phone.')
})

test('killed anywhere inside setPc: no PC result of an own entry is lost once its copy was shown', async () => {
  for (let n = 0; ; n++) {
    const { f, b } = setup()
    await b.add(e1)
    let left = n
    const step = <A extends unknown[]>(fn: (...a: A) => Promise<void>) => async (...a: A) => {
      if (left-- <= 0) throw new Error('killed')
      await fn(...a)
    }
    const dying: Files = { ...f, write: step(f.write), rename: step(f.rename), remove: step(f.remove) }
    const done = await createOwnStore(dying).book('live').setPc('A', data([e1], { settled: [res(e1, 3)] })).then(() => true, () => false)
    const after = createOwnStore(f)
    const shown = rets(await after.book('live').view(side('A')))
    await after.clearPc()
    if (shown.length) assert.deepEqual(rets(await after.book('live').view(ALONE)), [[e1.id, 3]], `killed after ${n} steps`)
    if (done) return
  }
})

test('an own entry the PC refused is left out while paired and counts again unpaired', async () => {
  const { b } = setup()
  await b.add(e1)
  await b.add(e2)
  await b.addText(lines({ entry: e1 }), 'backup')
  const paired = side('A', { refused: new Set([e1.id]) })
  assert.deepEqual(ids(await b.view(paired)), [e2.id])
  await b.setPc('A', data([e3]))
  assert.deepEqual(ids(await b.view(paired)), [e3.id, e2.id])
  assert.deepEqual(ids(await b.view(ALONE)), [e1.id, e2.id])
})

test('a copy of another PC is ignored; a broken answer replaces no copy', async () => {
  const { b } = setup()
  await b.add(e2)
  await b.setPc('A', data([e1]))
  assert.deepEqual(ids(await b.view(side('B'))), [e2.id])
  assert.deepEqual(ids(await b.view(ALONE)), [e2.id])
  await assert.rejects(b.setPc('A', { error: 'x' } as never))
  assert.deepEqual(ids(await b.view(side('A'))), [e1.id, e2.id])
})

test('entries of a restored PC file show, are not in ownText and never lose against own ones', async () => {
  const { b } = setup()
  await b.add(e1)
  await b.forRun(ALONE).book.settle(e1.id, 20, res(e1, 5))
  const file = lines({ entry: e1 }, { settled: e1.id, s: res(e1, 8) }, { entry: e2 }, { settled: e2.id, s: res(e2, 9) }, { entry: { ...e3, book: 'test' } })
  assert.equal(await b.addText(file, 'backup'), 4)
  assert.equal(await b.addText(file, 'backup'), 0)
  const v = await b.view(ALONE)
  assert.deepEqual(ids(v), [e1.id, e2.id])
  assert.deepEqual(rets(v), [[e1.id, 5], [e2.id, 9]])
  assert.ok(!(await b.ownText()).includes(e2.id))
  assert.ok((await b.backupText()).includes(e2.id))
  // Given up by hand in the area it lives in.
  assert.equal(await b.giveUp(e2.id, 1e9), true)
  assert.equal(await b.giveUp(e2.id, 1e9), false)
  assert.ok(!(await b.ownText()).includes(e2.id))
  assert.deepEqual((await b.view(ALONE)).dropped, [{ id: e2.id, h: 5, manual: true }])
  assert.equal(await b.giveUp('2026-01-01_9', 1e9), false)
})

test('ownText on an empty phone gives the same book back, PC results first', async () => {
  const { b } = setup()
  await b.add(e1)
  await b.forRun(ALONE).book.settle(e1.id, 20, res(e1, 5))
  await b.setPc('A', data([e1], { settled: [res(e1, 3)], lessons: { [e1.id]: lesson('From the PC.') } }))
  const other = setup().b
  await other.addText(await b.ownText(), 'own')
  assert.deepEqual(await other.view(ALONE), await b.view(ALONE))
  assert.equal(await other.addText(await b.ownText(), 'own'), 0)
})

test('forRun: due() and lessons only for entries the PC lacks', async () => {
  const { b } = setup()
  for (const e of [e1, e2, e3]) await b.add(e)
  await b.addText(lines({ entry: e4 }), 'backup')
  await b.setPc('A', data([e1], { settled: [res(e1, 3)] }))
  const s = side('A', { taken: new Set([e2.id]) })
  const { book } = b.forRun(s)
  assert.deepEqual((await book.due('AAPL')).map((e) => e.id), [e3.id, e4.id])
  assert.deepEqual(await book.due('MSFT'), [])
  const mine = async (e: BookEntry) => b.mine(e.id, s)
  assert.deepEqual([await mine(e1), await mine(e2), await mine(e3), await mine(e4)], [false, false, true, true])
  const before = [await b.ownText(), await b.backupText()]
  await book.settle(e1.id, 5, res(e1, 1, 5))
  await book.settle(e2.id, 20, res(e2, 1))
  assert.deepEqual([await b.ownText(), await b.backupText()], before)
  for (const e of [e3, e4]) {
    await book.settle(e.id, 20, res(e, 2))
    await book.addLesson(e.id, 'Yes.', 'm', 6)
  }
  const v = await book.read('AAPL')
  assert.deepEqual(Object.keys(v.lessons).sort(), [e3.id, e4.id])
  assert.deepEqual((await book.read('MSFT')).entries, [])
})

test('a lesson the phone paid for shows until the PC has one, and again unpaired', async () => {
  const { f, b } = setup()
  await b.add(e1)
  const { book } = b.forRun(side('A'))
  await book.settle(e1.id, 20, res(e1, 5))
  // The answer to the lesson request comes after this copy.
  await b.setPc('A', data([e1]))
  await book.addLesson(e1.id, 'Paid for.', 'm', 6)
  const paired = await b.view(side('A'))
  assert.deepEqual([paired.settled, paired.lessons[e1.id].text], [[], 'Paid for.'])
  await createOwnStore(f).clearPc()
  assert.equal((await createOwnStore(f).book('live').view(ALONE)).lessons[e1.id].text, 'Paid for.')
  await b.setPc('A', data([e1], { settled: [res(e1, 5)], lessons: { [e1.id]: { text: 'Of the PC.', model: 'm', writtenAt: 7 } } }))
  assert.equal((await b.view(side('A'))).lessons[e1.id].text, 'Of the PC.')
})

test('forRun: add() only holds the entry; a bad or known one is refused', async () => {
  const { f, b } = setup()
  await b.setPc('A', data([e1]))
  const { book, held } = b.forRun(side('A'))
  const before = new Map(f.disk)
  assert.equal(held(), null)
  assert.equal(await book.add({ ...e2, rating: 'x' }), false)
  assert.equal(await book.add({ ...e2, book: 'test' }), false)
  assert.equal(await book.add(e1), false)
  assert.equal(held(), null)
  assert.equal(await book.add(e2), true)
  assert.equal(await book.add(e2), false)
  assert.deepEqual(held(), e2)
  assert.deepEqual(f.disk, before)
})

test('a book file cut off in its very first write is no book; the next write starts a clean one', async () => {
  const { f, b } = setup()
  f.disk.set('ai/book-live.txt.tmp', lines({ entry: e1 }, { entry: e2 }).slice(0, -20))
  assert.equal(await b.ownText(), '')
  assert.equal(await b.add(e3), true)
  assert.equal(await b.ownText(), lines({ entry: e3 }))
})

test('a book file that cannot be read is an error, never an empty book, and is not overwritten', async () => {
  const { f, b } = setup()
  await b.add(e1)
  await b.setPc('A', data([e1], { settled: [res(e1, 3)] }))
  const before = new Map(f.disk)
  for (const file of ['ai/book-live.txt', 'ai/kept-live.txt', 'ai/pc/book-live.json']) {
    const bad = createOwnStore({ ...f, read: async (p) => (p === file ? Promise.reject(new Error('io')) : f.read(p)) }).book('live')
    await assert.rejects(bad.view(side('A')), /io/, file)
    if (file !== 'ai/pc/book-live.json') await assert.rejects(bad.add(e2), /io/, file)
    assert.deepEqual(f.disk, before)
  }
})

test('a result of the PC that does not fit its entry shows while paired, but is not kept for good', async () => {
  const { b } = setup()
  await b.add(e1)
  await b.add(e2)
  const good = res(e1, 5)
  for (const bad of [{ ...good, ret: 50 }, { ...good, exit: 1e6, ret: 999900 }, { ...good, entryTime: e1.baseTime }, { ...good, exitTime: 4e9 }]) {
    await b.setPc('A', data([e1, e2], { settled: [bad, res(e2, 3)] }))
    assert.equal((await b.view(side('A'))).settled.length, 2)
    assert.deepEqual(rets(await b.view(ALONE)), [[e2.id, 3]])
  }
  await b.setPc('A', data([e1, e2], { settled: [good] }))
  assert.deepEqual(rets(await b.view(ALONE)).sort(), [[e1.id, 5], [e2.id, 3]])
})

test('what another phone reported to the PC about an own entry is not kept for good: the own result counts again, or it is open', async () => {
  const { b } = setup()
  for (const e of [e1, e2, e3]) await b.add(e)
  await b.forRun(ALONE).book.settle(e1.id, 20, res(e1, 5))
  const other = (e: BookEntry): BookSettlement => ({ ...res(e, 9), by: 'phone' })
  await b.setPc('A', data([e1, e2, e3], { settled: [other(e1), other(e2)], dropped: [{ id: e3.id, h: 20, manual: true }], lessons: { [e1.id]: lesson('Paid for.') } }))
  assert.deepEqual(rets(await b.view(side('A'))).sort(), [[e1.id, 9], [e2.id, 9]])
  const alone = await b.view(ALONE)
  assert.deepEqual([rets(alone), alone.dropped], [[[e1.id, 5]], []])
  // The lesson fits the own result and stays.
  assert.equal(alone.lessons[e1.id].text, 'Paid for.')
})
