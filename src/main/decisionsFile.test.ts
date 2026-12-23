import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createBook, lessonTriesFile } from './decisionsFile.ts'
import type { BookEntry, BookSettlement } from '../shared/analysis/book.ts'

// Past every expected end of the entries below.
const LATE = 1e9
const dir = () => mkdtemp(join(tmpdir(), 'kandleos-book-'))

function entry(k: number, over: Partial<BookEntry> = {}): BookEntry {
  return {
    id: `2026-11-0${k}_${k}`, book: 'test', symbol: 'AAPL', asOf: 1000 + k, decidedAt: 2000 + k, baseTime: 1000 + k,
    timeZone: 'America/New_York', rating: 'Buy', draft: null, horizon: 'MEDIUM', reason: 'because', provider: 'anthropic',
    model: 'm', source: 'yahoo', bench: null, benchSource: null,
    basis: { methods: ['technical'], parts: ['a'], version: 1 }, appVersion: '0.4.0', ...over
  }
}
const sett = (e: BookEntry, h: 5 | 20, ret = 1): BookSettlement => ({ id: e.id, h, entryTime: 1, entry: 100, exitTime: 2, exit: 101, ret, benchRet: null, excess: null })

test('entries survive a reload', async () => {
  const d = await dir()
  const b = createBook(d)
  const e = entry(1)
  assert.equal(await b.add(e), true)
  assert.equal(await b.add(e), false)
  await b.settle(e.id, 5, sett(e, 5))
  await b.settle(e.id, 20, 'unsettleable')
  const r = await createBook(d).read()
  assert.deepEqual(r.entries, [e])
  assert.equal(r.settled.length, 1)
  assert.deepEqual(r.dropped, [{ id: e.id, h: 20 }])
})

test('broken line is skipped', async () => {
  const d = await dir()
  const e = entry(1)
  await writeFile(join(d, 'book.jsonl'), 'nonsense\n' + JSON.stringify({ entry: e }) + '\n{"entry":{"id":"x"}}\n{"lesson":"zz","text":"x","model":"m","writtenAt":1}\n' + JSON.stringify({ entry: entry(2) }))
  const r = await createBook(d).read()
  assert.deepEqual(r.entries.map((x) => x.id), [e.id, entry(2).id])
  assert.deepEqual(r.lessons, {})
  // an unterminated last line gets a newline before the next append
  const b = createBook(d)
  await b.add(entry(3))
  assert.equal((await createBook(d).read()).entries.length, 3)
})

test('half settled stays due', async () => {
  const b = createBook(await dir())
  const e1 = entry(1)
  const e2 = entry(2, { symbol: 'MSFT', baseTime: 500 })
  await b.add(e1)
  await b.add(e2)
  assert.deepEqual((await b.due()).map((e) => e.id), [e2.id, e1.id])
  assert.deepEqual((await b.due('AAPL')).map((e) => e.id), [e1.id])
  await b.settle(e1.id, 5, sett(e1, 5))
  assert.equal((await b.due('AAPL')).length, 1)
  await b.settle(e1.id, 20, sett(e1, 20))
  assert.equal((await b.due('AAPL')).length, 0)
  await b.settle(e2.id, 5, 'unsettleable')
  await b.settle(e2.id, 20, 'unsettleable')
  assert.equal((await b.due()).length, 0)
})

test('second settlement of the same horizon is ignored', async () => {
  const d = await dir()
  const b = createBook(d)
  const e = entry(1)
  await b.add(e)
  await b.settle(e.id, 5, sett(e, 5, 1))
  await b.settle(e.id, 5, sett(e, 5, 9))
  await b.settle(e.id, 5, 'unsettleable')
  await b.settle(e.id, 20, 'unsettleable')
  await b.settle(e.id, 20, sett(e, 20))
  await b.settle(e.id, 5, sett(e, 20)) // wrong h
  await b.settle('nope', 5, sett(e, 5)) // unknown id
  const r = await createBook(d).read()
  assert.deepEqual(r.settled.map((s) => s.ret), [1])
  assert.deepEqual(r.dropped, [{ id: e.id, h: 20 }])
  assert.equal((await readFile(join(d, 'book.jsonl'), 'utf8')).trim().split('\n').length, 3)
})

test('lesson only after the 20-day settlement', async () => {
  const b = createBook(await dir())
  const e = entry(1)
  await b.add(e)
  await b.addLesson(e.id, 'early', 'm', 1)
  assert.deepEqual((await b.read()).lessons, {})
  await b.settle(e.id, 20, 'unsettleable')
  await b.addLesson(e.id, 'dropped', 'm', 1)
  assert.deepEqual((await b.read()).lessons, {})
  const f = entry(2)
  await b.add(f)
  await b.settle(f.id, 20, sett(f, 20))
  await b.addLesson(f.id, '   ', 'm', 1)
  assert.deepEqual((await b.read()).lessons, {})
  await b.addLesson(f.id, ' ' + 'x'.repeat(900) + ' ', 'm', 5)
  await b.addLesson(f.id, 'second', 'm', 6)
  const l = (await b.read()).lessons[f.id]
  assert.equal(l.text.length, 800)
  assert.equal(l.writtenAt, 5)
})

test('read gives copies and filters by symbol', async () => {
  const b = createBook(await dir())
  const a = entry(1)
  const m = entry(2, { symbol: 'MSFT' })
  await b.add(a)
  await b.add(m)
  await b.settle(m.id, 20, sett(m, 20))
  const r = await b.read('AAPL')
  assert.deepEqual(r.entries.map((e) => e.id), [a.id])
  assert.equal(r.settled.length, 0)
  r.entries.pop()
  assert.equal((await b.read('AAPL')).entries.length, 1)
  assert.equal((await b.read('MSFT')).settled.length, 1)
})

test('books are separate folders', async () => {
  const root = await dir()
  const test_ = createBook(join(root, 'test'))
  const live = createBook(join(root, 'live'))
  await test_.add(entry(1))
  assert.equal((await live.read()).entries.length, 0)
  assert.equal((await test_.read()).entries.length, 1)
})

test('rejected lessons write no line', async () => {
  const d = await dir()
  const b = createBook(d)
  const e = entry(1)
  await b.add(e)
  const lines = async () => (await readFile(join(d, 'book.jsonl'), 'utf8')).trim().split('\n').length
  await b.addLesson(e.id, 'early', 'm', 1)
  await b.addLesson('nope', 'x', 'm', 1)
  await b.settle(e.id, 20, 'unsettleable')
  await b.addLesson(e.id, 'dropped', 'm', 1)
  assert.equal(await lines(), 2)
  const f = entry(2)
  await b.add(f)
  await b.settle(f.id, 20, sett(f, 20))
  await b.addLesson(f.id, 'one', 'm', 1)
  await b.addLesson(f.id, 'two', 'm', 2)
  assert.equal(await lines(), 5)
})

test('due gives copies', async () => {
  const b = createBook(await dir())
  const e = entry(1)
  await b.add(e)
  ;(await b.due())[0].symbol = 'XXX'
  assert.equal((await b.due())[0].symbol, 'AAPL')
})

test('an unreadable book file fails instead of looking empty', async () => {
  const d = await dir()
  await mkdir(join(d, 'book.jsonl')) // reading a folder fails with EISDIR, not ENOENT
  await assert.rejects(createBook(d).read())
})

test('giveUp drops only open horizons and marks them manual', async () => {
  const d = await dir()
  const b = createBook(d)
  const e = entry(1)
  await b.add(e)
  await b.settle(e.id, 5, sett(e, 5))
  assert.equal(await b.giveUp(e.id, LATE), true)
  const expected = [{ id: e.id, h: 20, manual: true }]
  assert.deepEqual((await b.read()).dropped, expected)
  assert.deepEqual((await createBook(d).read()).dropped, expected)
  assert.equal(await b.giveUp(e.id, LATE), false)
})

test('giveUp of an unknown id is false and writes nothing', async () => {
  const d = await dir()
  const b = createBook(d)
  assert.equal(await b.giveUp('2026-11-01_1', LATE), false)
  await assert.rejects(readFile(join(d, 'book.jsonl'), 'utf8'))
})

const J = (...l: object[]) => l.map((x) => JSON.stringify(x)).join('\n') + '\n'
const lesson = (id: string, text = 'Waiting paid off.') => ({ lesson: id, text, model: 'm', writtenAt: 5 })

test('merge adds new entries, results and lessons, keeps what is there', async () => {
  const d = await dir()
  const b = createBook(d)
  const x = entry(1)
  const y = entry(2)
  await b.add(x)
  await b.settle(x.id, 5, sett(x, 5, 1))
  const n = await b.merge(J({ entry: { ...x, reason: 'other' } }, { settled: x.id, s: sett(x, 5, 9) }, { settled: x.id, s: sett(x, 20) }, { entry: y }, lesson(x.id)), 'test')
  assert.equal(n, 3)
  const r = await createBook(d).read()
  assert.equal(r.entries.find((e) => e.id === x.id)!.reason, 'because')
  assert.equal(r.settled.find((s) => s.id === x.id && s.h === 5)!.ret, 1)
  assert.equal(r.settled.filter((s) => s.id === x.id).length, 2)
  assert.deepEqual(r.entries.map((e) => e.id), [x.id, y.id])
  assert.equal(r.lessons[x.id].text, 'Waiting paid off.')
})

test('merge skips lines of another kind', async () => {
  const d = await dir()
  const b = createBook(d)
  assert.equal(await b.merge(J({ entry: entry(1) }), 'live'), 0)
  assert.equal(await b.exportData(), '')
})

test('merge skips broken lines and runs a lesson through acceptLesson', async () => {
  const d = await dir()
  const b = createBook(d)
  const x = entry(1)
  const n = await b.merge('nonsense\n' + J({ entry: x }, { settled: x.id, s: sett(x, 20) }, lesson(x.id, 'Gain was 42 % here.')), 'test')
  assert.equal(n, 2)
  assert.deepEqual((await b.read()).lessons, {})
})

test('merge writes once and survives a reload', async () => {
  const d = await dir()
  const b = createBook(d)
  const x = entry(1)
  assert.equal(await b.merge(J({ entry: x }, { entry: entry(2) }), 'test'), 2)
  assert.equal(await b.merge(J({ entry: x }), 'test'), 0)
  assert.equal((await readFile(join(d, 'book.jsonl'), 'utf8')).split('\n').filter(Boolean).length, 2)
  assert.equal((await createBook(d).read()).entries.length, 2)
})

test('merge into an empty book restores entry, results and lesson together', async () => {
  const d = await dir()
  const x = entry(1)
  assert.equal(await createBook(d).merge(J({ entry: x }, { settled: x.id, s: sett(x, 5) }, { settled: x.id, s: sett(x, 20) }, lesson(x.id)), 'test'), 4)
  const r = await createBook(d).read()
  assert.equal(r.entries.length, 1)
  assert.equal(r.settled.length, 2)
  assert.equal(r.lessons[x.id].text, 'Waiting paid off.')
})

test('exportData returns the file text', async () => {
  const d = await dir()
  const b = createBook(d)
  assert.equal(await b.exportData(), '')
  await b.add(entry(1))
  assert.equal(await b.exportData(), await readFile(join(d, 'book.jsonl'), 'utf8'))
  assert.equal((await b.exportData()).split('\n').filter(Boolean).length, 1)
})

test('merge (backup restore) keeps the rates part of an entry unchanged', async () => {
  const d = await dir()
  const x = entry(1, { basis: { methods: ['technical', 'risk', 'scenarios'], parts: ['candles', 'benchmark', 'rates'], version: 2 } })
  assert.equal(await createBook(d).merge(J({ entry: x }), 'test'), 1)
  assert.deepEqual((await createBook(d).read()).entries, [x])
})

test('the tries for a lesson last over a restart; a missing or broken file counts none, one that cannot be read fails', async () => {
  const file = join(await dir(), 'lesson-tries.json')
  assert.equal(await lessonTriesFile(file).take('a'), true)
  assert.equal(await lessonTriesFile(file).take('a'), true)
  assert.equal(await lessonTriesFile(file).take('a'), false)
  await writeFile(file, '{"a":')
  assert.equal(await lessonTriesFile(file).take('a'), true)
  const folder = await dir()
  await assert.rejects(lessonTriesFile(folder).take('a'))
})
