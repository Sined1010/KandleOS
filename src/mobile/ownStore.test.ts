import test from 'node:test'
import assert from 'node:assert/strict'
import type { Files } from './storeFile.ts'
import type { NewAnalysis } from '../main/analysisRun.ts'
import type { BookEntry } from '../shared/analysis/book.ts'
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
    remove: async (p) => void disk.delete(p)
  }
  return f
}

const run = (id: string, over: Record<string, unknown> = {}): NewAnalysis =>
  ({ format: 1, method: 'technical', id, symbols: ['AAPL'], report: 'r', check: { untagged: 0, mismatched: 0 }, sheet: { method: 'technical', lang: 'de', notes: [], facts: [], gaps: [] }, asOf: 1, createdAt: 1, model: 'm', provider: 'anthropic', ...over }) as unknown as NewAnalysis
const entry = (k: number): BookEntry => ({
  id: `2026-11-0${k}_${k}`, book: 'live', symbol: 'AAPL', asOf: 1000 + k, decidedAt: 2000 + k, baseTime: 1000 + k,
  timeZone: 'America/New_York', rating: 'Buy', draft: null, horizon: 'MEDIUM', reason: 'because', provider: 'anthropic',
  model: 'm', source: 'yahoo', bench: null, benchSource: null, basis: { methods: ['technical'], parts: ['a'], version: 1 }, appVersion: '0.4.0'
})
const line = (k: number) => JSON.stringify({ entry: entry(k) }) + '\n'
const ids = (xs: { id: string }[]) => xs.map((x) => x.id)
const outbox = (f: { disk: Map<string, string> }) => JSON.parse(f.disk.get('ai/outbox.json') ?? '{}')

test('saveRun twice with the same id lists it once', async () => {
  const s = createOwnStore(memFiles())
  await s.saveRun(run('2026-01-01_1'))
  await s.saveRun(run('2026-01-01_1', { report: 'other' }))
  assert.deepEqual(ids(await s.list('AAPL')), ['2026-01-01_1'])
  assert.equal(await s.outboxCount(), 1)
  assert.equal((await s.saved('AAPL', '2026-01-01_1'))?.report, 'r')
  assert.equal(await s.saved('AAPL', 'nope'), null)
})

test('21 runs: 20 listed newest first, the outbox keeps all 21; folder runs have their own key', async () => {
  const f = memFiles()
  const s = createOwnStore(f)
  for (let i = 1; i <= 21; i++) await s.saveRun(run(`2026-01-${String(i).padStart(2, '0')}_${i}`))
  const l = await s.list('AAPL')
  assert.equal(l.length, 20)
  assert.equal(l[0].id, '2026-01-21_21')
  assert.ok(!ids(l).includes('2026-01-01_1'))
  assert.equal(await s.outboxCount(), 21)
  assert.equal((await s.pending()).runs.length, 21)
  const FOLDER = '12345678-1234-1234-1234-123456789abc'
  await s.saveRun(run('2026-02-01_1', { folderId: FOLDER }))
  assert.deepEqual(ids(await s.list(`_folder-${FOLDER}`)), ['2026-02-01_1'])
  assert.equal(ids(await s.list('AAPL')).includes('2026-02-01_1'), false)
})

test('broken files give an empty list and drop broken entries, no throw', async () => {
  const f = memFiles()
  const s = createOwnStore(f)
  f.disk.set('ai/runs/AAPL.json', '{broken')
  f.disk.set('ai/outbox.json', 'nope')
  assert.deepEqual(await s.list('AAPL'), [])
  assert.equal(await s.outboxCount(), 0)
  assert.deepEqual(await s.pending(), { runs: [], books: { live: '', test: '' } })
  f.disk.set('ai/runs/AAPL.json', JSON.stringify([run('2026-01-01_1'), { format: 1 }]))
  assert.deepEqual(ids(await s.list('AAPL')), ['2026-01-01_1'])
})

test('book: PC copy plus outbox lines; giveUp appends to own lines; settle and addLesson change nothing', async () => {
  const f = memFiles()
  f.disk.set('ai/pc-book-live.txt', line(1))
  const s = createOwnStore(f)
  assert.equal(await s.book('live').add(entry(2)), true)
  const b = s.book('live')
  assert.deepEqual(ids((await b.read()).entries), [entry(1).id, entry(2).id])
  assert.equal(await b.giveUp(entry(1).id, 1e9), true)
  const own = (await s.pending()).books.live
  assert.equal(own, line(2) + JSON.stringify({ dropped: entry(1).id, h: 5, manual: true }) + '\n' + JSON.stringify({ dropped: entry(1).id, h: 20, manual: true }) + '\n')
  const before = new Map(f.disk)
  await b.settle(entry(2).id, 5, 'unsettleable')
  await b.addLesson(entry(2).id, 'x', 'm', 1)
  assert.deepEqual(f.disk, before)
  assert.equal((await s.pending()).books.test, '')
})

test('confirmSent keeps lines added during the transfer and runs it did not name', async () => {
  const f = memFiles()
  const s = createOwnStore(f)
  await s.saveRun(run('2026-01-01_1'))
  await s.saveRun(run('2026-01-02_2'))
  await s.book('live').add(entry(1))
  const p = await s.pending()
  await s.book('live').add(entry(2))
  await s.confirmSent([p.runs[1].id], p.books)
  const after = await s.pending()
  assert.deepEqual(ids(after.runs), ['2026-01-02_2'])
  assert.equal(after.books.live, line(2))
  assert.equal(await s.outboxCount(), 1)
  assert.equal(outbox(f).books.live, line(2))
  assert.deepEqual(ids((await s.book('live').read()).entries), [entry(2).id])
})

test('confirmSent with copies shows a sent entry exactly once, no gap', async () => {
  const f = memFiles()
  const s = createOwnStore(f, () => 5000)
  assert.equal(await s.copyAge(), null)
  await s.book('live').add(entry(2))
  const p = await s.pending()
  await s.confirmSent([], p.books, { live: line(1) + line(2) })
  const r = await s.book('live').read()
  assert.deepEqual(ids(r.entries), [entry(1).id, entry(2).id])
  assert.equal((await s.pending()).books.live, '')
  assert.equal(await s.copyAge(), 0)
})

test('confirmSent([], empty, copies) only refreshes the copies', async () => {
  let now = 1000
  const s = createOwnStore(memFiles(), () => now)
  await s.book('test').add({ ...entry(3), book: 'test' })
  await s.confirmSent([], { live: '', test: '' }, { test: line(4).replace('"live"', '"test"') })
  const own = (await s.pending()).books.test
  assert.equal(own, JSON.stringify({ entry: { ...entry(3), book: 'test' } }) + '\n')
  assert.equal((await s.book('test').read()).entries.length, 2)
  now = 4000
  assert.equal(await s.copyAge(), 3000)
})

test('a PC copy without a final newline and an own line are both readable', async () => {
  const f = memFiles()
  f.disk.set('ai/pc-book-live.txt', line(1).trimEnd())
  const s = createOwnStore(f)
  await s.book('live').add(entry(2))
  assert.deepEqual(ids((await s.book('live').read()).entries), [entry(1).id, entry(2).id])
  assert.deepEqual(ids((await createOwnStore(f).book('live').read()).entries), [entry(1).id, entry(2).id])
})

test('a read error on the outbox rejects saveRun and leaves the file alone', async () => {
  const f = memFiles()
  const s = createOwnStore(f)
  await s.saveRun(run('2026-01-01_1'))
  const before = f.disk.get('ai/outbox.json')
  const bad: Files = { ...f, read: async (p) => (p === 'ai/outbox.json' ? Promise.reject(new Error('io')) : f.read(p)) }
  await assert.rejects(createOwnStore(bad).saveRun(run('2026-01-02_2')))
  assert.equal(f.disk.get('ai/outbox.json'), before)
})

test('a missing outbox falls back to its finished temp file', async () => {
  const f = memFiles()
  await createOwnStore(f).saveRun(run('2026-01-01_1'))
  f.disk.set('ai/outbox.json.tmp', f.disk.get('ai/outbox.json')!)
  f.disk.delete('ai/outbox.json')
  assert.deepEqual(ids((await createOwnStore(f).pending()).runs), ['2026-01-01_1'])
})

test('the outbox is not capped: a 51st run stays', async () => {
  const s = createOwnStore(memFiles())
  for (let i = 1; i <= 51; i++) await s.saveRun(run(`2026-01-01_${i}`, { symbols: [`S${i}`] }))
  assert.equal(await s.outboxCount(), 51)
})

test('a failing list write is swallowed: saveRun resolves and the run is in the outbox', async () => {
  const f = memFiles()
  const s = createOwnStore({ ...f, write: async (p, t) => (p.startsWith('ai/runs/') ? Promise.reject(new Error('disk full')) : f.write(p, t)) })
  await s.saveRun(run('2026-01-01_1'))
  assert.deepEqual(ids(outbox(f).runs), ['2026-01-01_1'])
})

test('a failing outbox write rejects saveRun', async () => {
  const f = memFiles()
  const s = createOwnStore({ ...f, write: async (p, t) => (p.startsWith('ai/outbox') ? Promise.reject(new Error('disk full')) : f.write(p, t)) })
  await assert.rejects(s.saveRun(run('2026-01-01_1')))
})
