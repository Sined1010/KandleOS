import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setHttp, type HttpRes } from '../data/http.ts'
import { hasRun, phoneRuns, readRun, removeRun, runDir, runsOf, saveRunIfNew } from '../main/analysisFiles.ts'
import type { NewAnalysis } from '../main/analysisRun.ts'
import { createBook } from '../main/decisionsFile.ts'
import { dropPhone, importBatch, takenFrom } from '../main/phoneImport.ts'
import { switchPc, usePcStatus } from '../renderer/src/lib/pcStatus.ts'
import { asOfDay } from '../shared/analysis/asof.ts'
import type { BookEntry, BookSettlement } from '../shared/analysis/book.ts'
import { createAnalysisView } from './analysisView.ts'
import { ownBook, runOwn, type OwnOpts } from './ownRun.ts'
import { createOwnStore, type OwnStore } from './ownStore.ts'
import type { Call } from './remote.ts'
import type { Files } from './storeFile.ts'
import { transfer } from './transfer.ts'

;(globalThis as { __APP_VERSION__?: string }).__APP_VERSION__ = '0.0.0-test'

const MIN = 60_000
const DAY = 86_400_000
const NOW = Date.UTC(2026, 11, 10, 12)
const MB = 1024 * 1024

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

/** The k-th run was made k minutes after the first, all within the hours before NOW. */
const at = (k: number) => NOW - 10 * 60 * MIN + k * MIN
const idAt = (ms: number) => `${asOfDay(Math.floor(ms / 1000))}_${ms}`
const id = (k: number) => idAt(at(k))
const run = (k: number, over: Record<string, unknown> = {}): NewAnalysis => {
  const ms = at(k)
  return {
    format: 1, method: 'technical', id: idAt(ms), symbols: ['AAPL'], report: 'r', check: { untagged: 0, mismatched: 0 },
    sheet: { method: 'technical', symbols: ['AAPL'], lang: 'de', notes: [], facts: [], gaps: [] }, asOf: Math.floor(ms / 1000), createdAt: ms, model: 'm', provider: 'anthropic', ...over
  } as unknown as NewAnalysis
}
const entry = (k: number, over: Partial<BookEntry> = {}): BookEntry => ({
  id: id(k), book: 'live', symbol: 'AAPL', asOf: Math.floor(at(k) / 1000), decidedAt: at(k), baseTime: Math.floor(at(k) / 1000) - 86400, timeZone: 'America/New_York', rating: 'Buy', draft: null,
  horizon: 'MEDIUM', reason: 'because', provider: 'anthropic', model: 'm', source: 'Alpaca', bench: null, benchSource: null, basis: { methods: ['technical'], parts: ['a'], version: 2 }, appVersion: '1', ...over
})
const rated = (k: number, over: Record<string, unknown> = {}) => run(k, { method: 'rating', book: 'live', rating: { final: 'Buy', draft: null, horizon: 'MEDIUM', reason: null, risk: null }, ...over })
const result = (k: number, ret: number): BookSettlement => ({ id: id(k), h: 5, entryTime: 1, entry: 100, exitTime: 2, exit: 100 + ret, ret, benchRet: null, excess: null })
const ids = (xs: { id: string }[]) => xs.map((x) => x.id)
const span = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => from + i)

type Batch = { runs: NewAnalysis[]; books: Record<string, string> }
let pcs = 0

/**
 * A paired PC: the real import on real files. `over` answers an op instead (`real` does what the PC does). Its id is new every
 * time, as what the transfer remembers belongs to one PC.
 */
async function pairedPc(over: Record<string, (args: unknown, real: () => Promise<unknown>) => unknown> = {}) {
  const pcId = `PC-${++pcs}`
  usePcStatus.setState({ state: 'online', pcId })
  const root = await mkdtemp(join(tmpdir(), 'transfer-'))
  const books = { live: createBook(join(root, 'live')), test: createBook(join(root, 'test')), replay: createBook(join(root, 'replay')) }
  const clock = { now: NOW }
  const io = {
    saveRun: (a: NewAnalysis) => saveRunIfNew(root, a),
    hasRun: (a: NewAnalysis) => hasRun(root, a),
    runOf: (symbol: string, runId: string) => readRun(root, { symbols: [symbol] }, runId),
    phoneRuns: (device?: string) => phoneRuns(root, device),
    isGone: () => false,
    runsOf: (device: string) => runsOf(root, device),
    removeRun,
    hasSource: () => true,
    book: (kind: 'live' | 'test' | 'replay') => books[kind]
  }
  const ops: Record<string, (args: unknown) => Promise<unknown>> = {
    'analysis.import': (b) => importBatch(b, io, clock.now),
    'analysis.book': async (kind) => ({ ...(await books[kind as 'live'].read()), rows: [] }),
    'analysis.settle': async (kind) => ({ ...(await books[kind as 'live'].read()), rows: [] }),
    'analysis.list': async () => []
  }
  const calls: { op: string; args: unknown }[] = []
  // As linkClient.ts: through JSON, and nothing goes out for a PC that is no longer the paired one.
  const call: Call = async (op, args) => {
    if (usePcStatus.getState().pcId !== pcId) throw new Error('not-paired')
    const sent = JSON.parse(JSON.stringify(args ?? null))
    calls.push({ op, args: sent })
    const real = () => ops[op](sent)
    return JSON.parse(JSON.stringify((await (over[op] ? over[op](sent, real) : real())) ?? null))
  }
  const batches = () => calls.filter((c) => c.op === 'analysis.import').map((c) => c.args as Batch)
  /** The PC's data is gone, its id is not. */
  const wipe = async () => {
    await rm(root, { recursive: true })
    await mkdir(root)
    Object.assign(books, { live: createBook(join(root, 'live')), test: createBook(join(root, 'test')) })
  }
  return { pcId, root, io, books, clock, over, wipe, call, calls, batches, pc: { pcId, app: '1.2.0' }, sentIds: () => batches().map((b) => ids(b.runs)) }
}

async function phone(runs: number[], ratings: number[] = []) {
  const f = memFiles()
  const store = createOwnStore(f)
  for (const k of runs) await store.saveRun(run(k), null)
  for (const k of ratings) await store.saveRun(rated(k), entry(k))
  return { f, store }
}
/** As after a start of the app: nothing is remembered but the files. */
const restart = async () => void (await transfer(() => Promise.reject(Object.assign(new Error('offline'), { gone: true })), createOwnStore(memFiles()), { pcId: 'none', app: '' }))
const shown = async (store: OwnStore, pcId: string | null) => store.book('live').view(await store.side(pcId))
const taken = async (store: OwnStore, pcId: string) => {
  const { runs, entries } = await store.sent(pcId)
  const ok = (s: object) => Object.entries(s).filter(([, m]) => 'ok' in m).map(([k]) => k).sort()
  return { runs: ok(runs), entries: ok(entries) }
}
const opts = (store: OwnStore, pcId: () => string | null, over: Partial<OwnOpts> = {}): OwnOpts => ({
  store, key: async () => 'test-key', finnhub: () => '', cancelled: () => false, onStep: () => {}, used: { in: 0, out: 0 }, secCache: { read: async () => null, write: async () => {} },
  side: async () => store.side(pcId()), ...over
})

test('after the transfer runs and lines are still on the phone; a run and its entry go in one call, at most 10 per call; the next connection sends nothing', async () => {
  const { f, store } = await phone(span(1, 21), [22, 23])
  const pc = await pairedPc()
  const before = new Map(f.disk)
  await transfer(pc.call, store, pc.pc, NOW)
  assert.deepEqual(pc.sentIds(), [span(1, 10).map(id), span(11, 20).map(id), span(21, 23).map(id)])
  assert.deepEqual(pc.batches().map((b) => Object.keys(b.books)), [[], [], ['live']])
  for (const [p, s] of before) assert.equal(f.disk.get(p), s, p)
  assert.deepEqual(await taken(store, pc.pcId), { runs: span(1, 23).map(id), entries: [id(22), id(23)] })
  assert.deepEqual(ids((await pc.books.live.read()).entries), [id(22), id(23)])
  // The book is fetched once after it, that of the other kind had nothing to send.
  assert.deepEqual(pc.calls.slice(3), [{ op: 'analysis.settle', args: 'live' }])
  await transfer(pc.call, store, pc.pc, NOW + MIN)
  assert.equal(pc.calls.length, 4)
})

test('the answer is lost: sent again, the PC says have, everything is noted once', async () => {
  const { store } = await phone([1], [2])
  let lost = true
  const pc = await pairedPc({ 'analysis.import': async (_a, real) => {
    const a = await real()
    if (lost) throw new Error('offline')
    return a
  } })
  await transfer(pc.call, store, pc.pc, NOW)
  assert.deepEqual(await taken(store, pc.pcId), { runs: [], entries: [] })
  // The PC may have it: meanwhile the phone pays for no lesson about it.
  assert.equal(await store.book('live').paysLesson(id(2), await store.side(pc.pcId)), false)
  assert.deepEqual(ids((await shown(store, pc.pcId)).entries), [id(2)])
  lost = false
  await transfer(pc.call, store, pc.pc, NOW + 3 * MIN)
  assert.deepEqual(await taken(store, pc.pcId), { runs: [id(1), id(2)], entries: [id(2)] })
  assert.deepEqual(ids((await pc.books.live.read()).entries), [id(2)])
  assert.deepEqual(ids((await shown(store, pc.pcId)).entries), [id(2)])
  const n = pc.calls.length
  await transfer(pc.call, store, pc.pc, NOW + 4 * MIN)
  assert.equal(pc.calls.length, n)
})

test('a new PC gets every own run and no restored one', async () => {
  const { store } = await phone([1], [2])
  await store.saveRun(run(3), null, 'backup')
  await store.saveRun(rated(4), entry(4), 'backup')
  for (let i = 0; i < 2; i++) {
    const pc = await pairedPc()
    await transfer(pc.call, store, pc.pc, NOW)
    assert.deepEqual(pc.sentIds(), [[id(1), id(2)]])
    assert.deepEqual(ids((await pc.books.live.read()).entries), [id(2)])
  }
})

test('refused stays readable, does not count, is sent again after the PC app changed, not before', async () => {
  const { store } = await phone([], [1])
  // Runs the PC knows no provider for.
  await store.saveRun(rated(2, { provider: 'ollama' }), entry(2, { provider: 'ollama' }))
  const pc = await pairedPc()
  await transfer(pc.call, store, pc.pc, NOW)
  assert.deepEqual((await store.sent(pc.pcId)).runs, { [id(1)]: { ok: true }, [id(2)]: { why: 'provider', app: '1.2.0', at: NOW } })
  const o = opts(store, () => usePcStatus.getState().pcId)
  const b = await ownBook(o, 'live')
  assert.deepEqual([ids(b.entries), b.refused], [[id(1)], [{ why: 'provider', n: 1 }]])
  assert.deepEqual(ids(await store.list('AAPL')), [id(2), id(1)])
  await transfer(pc.call, store, pc.pc, NOW + 30 * DAY)
  assert.equal(pc.batches().length, 1)
  await transfer(pc.call, store, { ...pc.pc, app: '1.3.0' }, NOW + 30 * DAY)
  assert.deepEqual(pc.sentIds()[1], [id(2)])
  // Without that PC it counts again.
  await switchPc(null, async () => store)
  const alone = await ownBook(o, 'live')
  assert.deepEqual([ids(alone.entries), alone.refused], [[id(1), id(2)], undefined])
})

test('full: nothing is sent for 24 hours, then again', async () => {
  const { store } = await phone(span(1, 12), [13])
  const pc = await pairedPc()
  const room = pc.io.phoneRuns
  pc.io.phoneRuns = async () => ({ n: 2000, bytes: 0 })
  await transfer(pc.call, store, pc.pc, NOW)
  // The rest is not tried either: it would go up only to be refused.
  assert.equal(pc.calls.length, 1)
  await store.saveRun(run(14), null)
  await transfer(pc.call, store, pc.pc, NOW + DAY - MIN)
  assert.equal(pc.calls.length, 1)
  pc.io.phoneRuns = room
  await transfer(pc.call, store, pc.pc, NOW + DAY)
  assert.deepEqual(await taken(store, pc.pcId), { runs: span(1, 14).map(id), entries: [id(13)] })
})

test('right after the transfer the phone shows the PC state of the entry', async () => {
  const { store } = await phone([], [1])
  await store.book('live').forRun(await store.side(null)).book.settle(id(1), 5, result(1, 7))
  const pc = await pairedPc()
  // The PC has the entry already, with another result.
  await pc.io.saveRun(rated(1))
  await pc.books.live.add(entry(1))
  await pc.books.live.settle(id(1), 5, result(1, 3))
  await transfer(pc.call, store, pc.pc, NOW)
  const v = await shown(store, pc.pcId)
  assert.deepEqual([ids(v.entries), v.settled.map((s) => s.ret)], [[id(1)], [3]])
})

test('entry taken, fetching the book fails: it still shows, but the next rating asks no lesson for it and does not settle it', async () => {
  const { store } = await phone([], [1])
  let off = true
  const pc = await pairedPc({ 'analysis.settle': (_a, real) => (off ? Promise.reject(new Error('offline')) : real()) })
  await transfer(pc.call, store, pc.pc, NOW)
  const side = await store.side(pc.pcId)
  assert.deepEqual(ids((await shown(store, pc.pcId)).entries), [id(1)])
  assert.equal(await store.book('live').paysLesson(id(1), side), false)
  assert.deepEqual(await store.book('live').forRun(side).book.due(), [])
  assert.equal(await store.book('live').hasPc(pc.pcId), false)
  // Fetched three minutes later, although there is nothing left to send.
  off = false
  await transfer(pc.call, store, pc.pc, NOW + 3 * MIN)
  assert.equal(pc.batches().length, 1)
  assert.equal(await store.book('live').hasPc(pc.pcId), true)
  assert.deepEqual(ids((await shown(store, pc.pcId)).entries), [id(1)])
})

test('results and give-ups by hand go with the entry; lessons and automatic give-ups stay here', async () => {
  const { store } = await phone([])
  // Old enough to be given up by hand.
  await store.saveRun(rated(1), entry(1, { baseTime: Math.floor(NOW / 1000) - 40 * 86400 }))
  const own = store.book('live')
  await own.addText([{ settled: id(1), s: result(1, 7) }, { dropped: id(1), h: 20, manual: true }, { lesson: id(1), text: 'It held up well.', model: 'm', writtenAt: 1 }].map((l) => JSON.stringify(l)).join('\n'), 'own')
  await store.saveRun(rated(2), entry(2))
  await own.addText(JSON.stringify({ dropped: id(2), h: 5 }), 'own')
  const pc = await pairedPc()
  await transfer(pc.call, store, pc.pc, NOW)
  const sent = pc.batches()[0].books.live.trim().split('\n').map((l) => Object.keys(JSON.parse(l))[0])
  assert.deepEqual(sent, ['entry', 'settled', 'dropped', 'entry'])
})

/** The book as the phone shows it, asked of this PC first. */
const viewOf = (store: OwnStore, pc: { call: Call }) => {
  const pcId = () => usePcStatus.getState().pcId
  return createAnalysisView({ store, opts: async () => opts(store, pcId), pc: pc.call, pcId, pcReady: () => pcId() !== null })
}
/** An entry old enough for a result after 5 days, and to be given up by hand after them. */
const aged = (k: number) => entry(k, { baseTime: Math.floor(at(k) / 1000) - 6 * 86400 })
const agedResult = (k: number): BookSettlement => {
  const from = aged(k).baseTime
  return { id: id(k), h: 5, entryTime: from + 86400, entry: 100, exitTime: from + 6 * 86400 - 1, exit: 107, ret: 7, benchRet: null, excess: null }
}

test('a result and a give-up that come later go to the PC that has the entry, without the run, once; the PC takes the result only without the source', async () => {
  for (const source of [false, true]) {
    const { store } = await phone([])
    for (const k of [1, 2]) await store.saveRun(rated(k), aged(k))
    const pc = await pairedPc()
    pc.io.hasSource = () => source
    await transfer(pc.call, store, pc.pc, NOW)
    // Unpaired the entries are the phone's; then the same PC again.
    await switchPc(null, async () => store)
    const own = store.book('live')
    await own.forRun(await store.side(null)).book.settle(id(1), 5, agedResult(1))
    assert.equal(await own.giveUp(id(2), NOW / 1000 + 20 * 86400), true)
    usePcStatus.setState({ pcId: pc.pcId })
    // The give-up counts at the PC only once the time is over on its clock too.
    pc.clock.now = NOW + 20 * DAY
    await transfer(pc.call, store, pc.pc, pc.clock.now)
    assert.deepEqual(pc.batches().map((b) => b.runs.length), [2, 0])
    const there = await pc.books.live.read()
    assert.deepEqual(there.settled.map((s) => [s.id, s.ret, s.by]), source ? [] : [[id(1), 7, 'phone']])
    assert.deepEqual(there.dropped, [{ id: id(2), h: 5, manual: true }])
    const v = await shown(store, pc.pcId)
    assert.deepEqual([ids(v.entries), v.settled.length, v.dropped.length], [[id(1), id(2)], source ? 0 : 1, 1])
    // Neither what the PC dropped nor what it worked out itself goes up again.
    await pc.books.live.settle(id(2), 20, { ...agedResult(2), h: 20, exitTime: aged(2).baseTime + 22 * 86400 })
    await viewOf(store, pc).book('live')
    const n = pc.batches().length
    for (const d of [21, 23, 60]) await transfer(pc.call, store, pc.pc, NOW + d * DAY)
    assert.equal(pc.batches().length, n)
  }
})

test('a later result without an answer: the entry stays the PC\'s, one more try, then rest', async () => {
  const { store } = await phone([])
  await store.saveRun(rated(1), aged(1))
  const pc = await pairedPc()
  await transfer(pc.call, store, pc.pc, NOW)
  await store.book('live').forRun(await store.side(null)).book.settle(id(1), 5, agedResult(1))
  pc.over['analysis.import'] = () => ({ runs: {}, entries: {} })
  for (const min of [1, 2, 3, 4]) await transfer(pc.call, store, pc.pc, NOW + min * MIN)
  assert.equal(pc.batches().length, 3)
  assert.equal(await store.book('live').mine(id(1), await store.side(pc.pcId)), false)
  delete pc.over['analysis.import']
  await transfer(pc.call, store, pc.pc, NOW + DAY + 4 * MIN)
  await transfer(pc.call, store, pc.pc, NOW + DAY + 5 * MIN)
  assert.equal(pc.batches().length, 4)
})

test('the PC lost its data but not its id: seen by its book, or by its answer to a later result, everything goes again; each entry counts once all the time', async () => {
  for (const by of ['book', 'answer']) {
    const { store } = await phone([1], [2])
    await store.saveRun(rated(3), aged(3))
    const pc = await pairedPc()
    await transfer(pc.call, store, pc.pc, NOW)
    await pc.wipe()
    const once = async () => assert.deepEqual(ids((await shown(store, pc.pcId)).entries).sort(), [id(2), id(3)])
    if (by === 'book') assert.deepEqual(ids((await viewOf(store, pc).book('live')).entries).sort(), [id(2), id(3)])
    else {
      await store.book('live').forRun(await store.side(null)).book.settle(id(3), 5, agedResult(3))
      await transfer(pc.call, store, pc.pc, NOW + MIN)
    }
    assert.deepEqual(await taken(store, pc.pcId), { runs: [], entries: [] })
    await once()
    await transfer(pc.call, store, pc.pc, NOW + 2 * MIN)
    assert.deepEqual(await taken(store, pc.pcId), { runs: [id(1), id(2), id(3)], entries: [id(2), id(3)] })
    assert.deepEqual(ids((await pc.books.live.read()).entries), [id(2), id(3)])
    await once()
  }
})

test('one book of the PC is lost while the answer about the other is on its way: no lesson is paid twice', async () => {
  const { store } = await phone([], [1])
  const pc = await pairedPc()
  await transfer(pc.call, store, pc.pc, NOW)
  await pc.wipe()
  await store.saveRun(rated(2, { book: 'test' }), entry(2, { book: 'test' }))
  pc.over['analysis.import'] = async (_a, real) => (await real(), Promise.reject(new Error('offline')))
  await transfer(pc.call, store, pc.pc, NOW + MIN)
  await viewOf(store, pc).book('live')
  assert.deepEqual(await taken(store, pc.pcId), { runs: [], entries: [] })
  assert.equal(await store.book('test').paysLesson(id(2), await store.side(pc.pcId)), false)
})

test('the PC says have but its book lacks the entry: sent again at most once in 24 hours', async () => {
  const f = memFiles()
  const clock = { now: NOW }
  const store = createOwnStore(f, () => clock.now)
  await store.saveRun(rated(1), entry(1))
  const pc = await pairedPc({
    'analysis.import': () => ({ runs: { [id(1)]: 'have' }, entries: { [id(1)]: 'have' } }),
    'analysis.book': () => ({ entries: [], settled: [], dropped: [], lessons: {} }),
    'analysis.settle': () => ({ entries: [], settled: [], dropped: [], lessons: {} })
  })
  const connect = async (ms: number) => {
    clock.now = ms
    await transfer(pc.call, store, pc.pc, ms)
    assert.deepEqual(ids((await viewOf(store, pc).book('live')).entries), [id(1)])
  }
  for (let min = 0; min < 24 * 60; min += 30) await connect(NOW + min * MIN)
  assert.equal(pc.batches().length, 2)
  await connect(NOW + DAY + MIN)
  await connect(NOW + DAY + 2 * MIN)
  assert.equal(pc.batches().length, 3)
})

test('a book asked for before the transfer, a failed one and one with an unreadable entry do not say that the PC lost anything', async () => {
  const { store } = await phone([], [1])
  let answer!: () => void
  const late = new Promise<void>((r) => (answer = r))
  const empty = { entries: [] as unknown[], settled: [], dropped: [], lessons: {} }
  const pc = await pairedPc({ 'analysis.book': (_a, real) => (pc.calls.filter((c) => c.op === 'analysis.book').length === 1 ? late.then(() => empty) : real()) })
  const early = viewOf(store, pc).book('live')
  await new Promise((r) => setImmediate(r))
  await transfer(pc.call, store, pc.pc, NOW)
  answer()
  assert.deepEqual(ids((await early).entries), [id(1)])
  const all = { runs: [id(1)], entries: [id(1)] }
  assert.deepEqual(await taken(store, pc.pcId), all)
  for (const bad of [() => Promise.reject(new Error('offline')), () => null, () => ({ ...empty, entries: null }), () => ({ ...empty, entries: [null] }), () => ({ ...empty, entries: [{ id: 5 }] }), () => ({ entries: [] })]) {
    pc.over['analysis.book'] = bad
    assert.deepEqual(ids((await viewOf(store, pc).book('live')).entries), [id(1)])
    assert.deepEqual(await taken(store, pc.pcId), all)
  }
})

test('an entry on its way costs no lesson, also when the app ends there; one that never went out does', async () => {
  const { f, store } = await phone([], [1])
  const pays = async (s: OwnStore, pcId: string) => s.book('live').paysLesson(id(1), await s.side(pcId))
  let during: boolean[] = []
  const pc = await pairedPc({ 'analysis.import': async (_a, real) => {
    // The app ends here: only the files are left.
    during = [await pays(store, pc.pcId), await pays(createOwnStore(f), pc.pcId)]
    return real()
  } })
  assert.equal(await pays(store, pc.pcId), true)
  await transfer(pc.call, store, pc.pc, NOW)
  assert.deepEqual(during, [false, false])
  for (const msg of ['offline', 'busy', 'unknown-op']) {
    const gone = await pairedPc({ 'analysis.import': () => Promise.reject(Object.assign(new Error(msg), { gone: msg === 'offline' })) })
    await transfer(gone.call, store, gone.pc, NOW)
    assert.equal(await pays(store, gone.pcId), true, msg)
  }
})

test('the clock of the PC was ahead and is set back: a pause is not longer for it', async () => {
  const { store } = await phone([1])
  const pc = await pairedPc({ 'analysis.import': () => Promise.reject(new Error('unknown-op')) })
  await transfer(pc.call, store, pc.pc, NOW + 5 * DAY)
  delete pc.over['analysis.import']
  await transfer(pc.call, store, pc.pc, NOW)
  assert.deepEqual((await taken(store, pc.pcId)).runs, [id(1)])
})

test('a line that comes after its run goes alone', async () => {
  const { store } = await phone([])
  await store.saveRun(rated(1), null)
  const pc = await pairedPc()
  await transfer(pc.call, store, pc.pc, NOW)
  await store.book('live').add(entry(1))
  await transfer(pc.call, store, pc.pc, NOW + MIN)
  assert.deepEqual(pc.batches()[1].runs, [])
  assert.deepEqual(await taken(store, pc.pcId), { runs: [id(1)], entries: [id(1)] })
})

test('an entry whose run is not on the phone (a cut backup file) goes to the PC, which has the run or says that it is missing; the book names it', async () => {
  const { store } = await phone([1])
  for (const k of [2, 3]) await store.book('live').add(entry(k))
  const pc = await pairedPc()
  await pc.io.saveRun(rated(2))
  await transfer(pc.call, store, pc.pc, NOW)
  assert.deepEqual(ids((await pc.books.live.read()).entries), [id(2)])
  const o = opts(store, () => usePcStatus.getState().pcId)
  const b = await ownBook(o, 'live')
  assert.deepEqual([ids(b.entries), b.refused], [[id(2)], [{ why: 'noRun', n: 1 }]])
  await transfer(pc.call, store, pc.pc, NOW + 30 * DAY)
  assert.equal(pc.batches().length, 1)
  // Alone it counts.
  await switchPc(null, async () => store)
  assert.deepEqual(ids((await ownBook(o, 'live')).entries), [id(2), id(3)])
})

test('a result from after the clock of the PC waits: it would drop it, and the phone would not send it again', async () => {
  const { store } = await phone([])
  await store.saveRun(rated(1), aged(1))
  const own = store.book('live')
  await own.forRun(await store.side(null)).book.settle(id(1), 5, { ...agedResult(1), exitTime: at(61) / 1000 })
  const pc = await pairedPc()
  pc.io.hasSource = () => false
  pc.clock.now = at(60)
  await transfer(pc.call, store, pc.pc, pc.clock.now)
  assert.deepEqual([ids((await pc.books.live.read()).entries), pc.batches()[0].books.live.includes('settled')], [[id(1)], false])
  pc.clock.now = at(61)
  await transfer(pc.call, store, pc.pc, pc.clock.now)
  assert.deepEqual((await pc.books.live.read()).settled.map((s) => [s.id, s.ret]), [[id(1), 7]])
})

test('removed at the PC with everything deleted there, then paired again: all of the phone comes back once, also twice a day', async () => {
  const { f, store } = await phone([1], [2])
  await store.saveRun(rated(3), aged(3))
  const pc = await pairedPc()
  pc.io.hasSource = () => false
  // Nothing open any more: the copy alone would not tell.
  await store.saveRun(rated(4), entry(4))
  const mine = async () => new Map([...f.disk].filter(([p]) => /^ai\/(runs|book)/.test(p)))
  const before = await mine()
  for (const n of [1, 2, 3]) {
    Object.assign(pc.io, { device: String(n).repeat(36) })
    for (const min of [0, 1, 2, 3]) await transfer(pc.call, store, pc.pc, NOW + (n * 10 + min) * MIN)
    const there = (await pc.books.live.read()).entries
    assert.deepEqual([ids(there).sort(), there.map((e) => e.device)], [[id(2), id(3), id(4)], Array(3).fill(String(n).repeat(36))], String(n))
    assert.deepEqual(await takenFrom(String(n).repeat(36), pc.io), { runs: 4, entries: 3, results: 0, unsure: false })
    assert.deepEqual(ids((await shown(store, pc.pcId)).entries).sort(), [id(2), id(3), id(4)])
    await switchPc(null, async () => store)
    await dropPhone(String(n).repeat(36), pc.io)
    assert.deepEqual((await pc.books.live.read()).entries, [])
    assert.equal((await phoneRuns(pc.root)).n, 0)
    // Untouched on the phone, and it counts there.
    assert.deepEqual(await mine(), before)
    assert.deepEqual(ids((await shown(store, null)).entries), [id(2), id(3), id(4)])
    usePcStatus.setState({ state: 'online', pcId: pc.pcId })
  }
})

test('runs without an entry deleted at the PC come back once after pairing again, never at a mere connection; one still there is not doubled', async () => {
  const { store } = await phone([1, 2, 3])
  const pc = await pairedPc()
  const [A, B] = ['a', 'b'].map((c) => c.repeat(36))
  Object.assign(pc.io, { device: A })
  await transfer(pc.call, store, pc.pc, NOW)
  await dropPhone(A, pc.io)
  // Still paired, as far as the phone knows.
  for (const min of [1, 2, 3]) await transfer(pc.call, store, pc.pc, NOW + min * MIN)
  assert.equal(pc.batches().length, 1)
  await saveRunIfNew(pc.root, run(2))
  await switchPc(null, async () => store)
  usePcStatus.setState({ state: 'online', pcId: pc.pcId })
  Object.assign(pc.io, { device: B })
  for (const min of [4, 5, 6]) await transfer(pc.call, store, pc.pc, NOW + min * MIN)
  assert.deepEqual(pc.sentIds(), [[1, 2, 3].map(id), [1, 2, 3].map(id)])
  assert.deepEqual([(await phoneRuns(pc.root)).n, await takenFrom(B, pc.io)], [3, { runs: 2, entries: 0, results: 0, unsure: false }])
})

test('ten runs the PC cannot tell about hold up no later one; they are sent once more, then rest for 24 hours', async () => {
  const { store } = await phone(span(1, 9), [10, 11])
  const pc = await pairedPc()
  // Files of a newer app: the PC gives no answer for them.
  for (const k of span(1, 10)) {
    await mkdir(runDir(pc.root, run(k)), { recursive: true })
    await writeFile(join(runDir(pc.root, run(k)), `${id(k)}.json`), '{"format":2}')
  }
  await transfer(pc.call, store, pc.pc, NOW)
  assert.deepEqual(pc.sentIds(), [span(1, 10).map(id), [id(11)]])
  assert.deepEqual(await taken(store, pc.pcId), { runs: [id(11)], entries: [id(11)] })
  assert.deepEqual(ids((await shown(store, pc.pcId)).entries).sort(), [id(10), id(11)])
  // Half a minute later it is too early: a run of the PC may still be going on.
  const early = pc.calls.length
  await transfer(pc.call, store, pc.pc, NOW + MIN / 2)
  assert.equal(pc.calls.length, early)
  // Three minutes later: behind what is new, and one by one.
  await store.saveRun(run(12), null)
  await transfer(pc.call, store, pc.pc, NOW + 3 * MIN)
  assert.deepEqual(pc.sentIds().slice(2), [[id(12)], ...span(1, 10).map((k) => [id(k)])])
  const n = pc.calls.length
  await transfer(pc.call, store, pc.pc, NOW + 3 * MIN + DAY - 1)
  assert.equal(pc.calls.length, n)
  await transfer(pc.call, store, pc.pc, NOW + 3 * MIN + DAY)
  assert.equal(pc.calls.length, n + 10)
  // An update of the PC app may know them.
  await transfer(pc.call, store, { ...pc.pc, app: '1.3.0' }, NOW + 4 * MIN + DAY)
  assert.equal(pc.calls.length, n + 20)
})

test('a run made after the PC clock waits without counting as unanswered', async () => {
  const { store } = await phone([1], [2])
  const pc = await pairedPc()
  await transfer(pc.call, store, pc.pc, at(2) - 1)
  assert.deepEqual(pc.sentIds(), [[id(1)]])
  assert.equal((await store.sent(pc.pcId)).runs[id(2)], undefined)
  await transfer(pc.call, store, pc.pc, NOW)
  assert.deepEqual(await taken(store, pc.pcId), { runs: [id(1), id(2)], entries: [id(2)] })
})

test('a run over 1.5 MB is never sent and counts as too large, with its entry; large ones are split over calls of 3 MB', async () => {
  const { store } = await phone([])
  await store.saveRun(rated(1, { report: 'x'.repeat(1.5 * MB) }), entry(1))
  for (const k of span(2, 6)) await store.saveRun(run(k, { report: 'ü'.repeat(0.6 * MB) }), null)
  const pc = await pairedPc()
  await transfer(pc.call, store, pc.pc, NOW)
  assert.deepEqual([(await taken(store, pc.pcId)).runs, (await store.sent(pc.pcId)).runs[id(1)]], [span(2, 6).map(id), { why: 'size', app: '1.2.0', at: NOW }])
  assert.deepEqual(pc.sentIds(), [[id(2), id(3)], [id(4), id(5)], [id(6)]])
  assert.deepEqual((await ownBook(opts(store, () => pc.pcId), 'live')).refused, [{ why: 'size', n: 1 }])
})

test('only ids of the call with a valid answer are noted', async () => {
  const { store } = await phone([], span(1, 12))
  const answers: unknown[] = [
    // Claims a run of the next call, says nothing of one and nonsense of another.
    { runs: { ...Object.fromEntries(span(3, 11).map((k) => [id(k), 'new'])), [id(2)]: 'maybe' }, entries: { [id(3)]: 'new', [id(12)]: 'new' } },
    { runs: 'all' }
  ]
  const pc = await pairedPc({ 'analysis.import': () => answers.shift(), 'analysis.settle': () => Promise.reject(new Error('offline')) })
  await transfer(pc.call, store, pc.pc, NOW)
  assert.deepEqual(await taken(store, pc.pcId), { runs: span(3, 10).map(id), entries: [id(3)] })
})

for (const msg of ['offline', 'busy', 'bad-batch', 'EACCES: permission denied …'])
  test(`import fails (${msg}): the round ends, nothing counts as taken; the second try after 3 minutes, then half an hour of rest`, async () => {
    const { store } = await phone(span(1, 25))
    let bad = true
    const pc = await pairedPc({ 'analysis.import': (_a, real) => (bad ? Promise.reject(new Error(msg)) : real()) })
    // The regular hello comes every 30 s.
    for (const min of [0, 0.5, 1, 2.5]) await transfer(pc.call, store, pc.pc, NOW + min * MIN)
    assert.equal(pc.calls.length, 1)
    for (const min of [3, 3.5, 6, 32.5]) await transfer(pc.call, store, pc.pc, NOW + min * MIN)
    assert.equal(pc.calls.length, 2)
    assert.deepEqual(await taken(store, pc.pcId), { runs: [], entries: [] })
    bad = false
    await transfer(pc.call, store, pc.pc, NOW + 33 * MIN)
    assert.deepEqual((await taken(store, pc.pcId)).runs, span(1, 25).map(id))
  })

test('a run the PC fails over holds up no other', async () => {
  const { store } = await phone(span(1, 12))
  const pc = await pairedPc({ 'analysis.import': (a, real) => ((a as Batch).runs.some((r) => r.id === id(1)) ? Promise.reject(new Error('failed')) : real()) })
  for (const h of [0, 1, 2, 3]) await transfer(pc.call, store, pc.pc, NOW + h * 60 * MIN)
  assert.deepEqual((await taken(store, pc.pcId)).runs, span(2, 12).map(id))
})

test('a PC app without the transfer is asked again only after 30 minutes; one that is gone counts as nothing', async () => {
  const { f, store } = await phone([1])
  const before = new Map(f.disk)
  const old = await pairedPc({ 'analysis.import': () => Promise.reject(new Error('unknown-op')) })
  for (const min of [0, 10, 29]) await transfer(old.call, store, old.pc, NOW + min * MIN)
  assert.equal(old.calls.length, 1)
  await transfer(old.call, store, old.pc, NOW + 30 * MIN)
  assert.equal(old.calls.length, 2)
  // Not even its hello was answered, so nothing was sent.
  const gone = await pairedPc({ 'analysis.import': () => Promise.reject(Object.assign(new Error('offline'), { gone: true })) })
  for (const min of [0, 1, 2]) await transfer(gone.call, store, gone.pc, NOW + min * MIN)
  assert.equal(gone.calls.length, 3)
  assert.deepEqual(f.disk, before)
})

test('two transfers at once send once; one for another PC does not get the answer of the first', async () => {
  const { store } = await phone([1])
  const a = await pairedPc()
  await Promise.all([transfer(a.call, store, a.pc, NOW), transfer(a.call, store, a.pc, NOW)])
  assert.equal(a.batches().length, 1)
  await store.saveRun(run(2), null)
  const b = await pairedPc()
  usePcStatus.setState({ pcId: a.pcId })
  const first = transfer(a.call, store, a.pc, NOW)
  usePcStatus.setState({ pcId: b.pcId })
  await Promise.all([first, transfer(b.call, store, b.pc, NOW)])
  assert.deepEqual((await taken(store, b.pcId)).runs, [id(1), id(2)])
})

test('unpaired, or paired with another PC, during the transfer: nothing of the old PC is kept as a copy, no entry is lost or doubled', async () => {
  for (const op of ['analysis.import', 'analysis.settle'])
    for (const next of [null, 'other']) {
      const { f, store } = await phone([], [1])
      const pc = await pairedPc({ [op]: async (_a, real) => {
        const a = await real()
        await switchPc(next, async () => store)
        return a
      } })
      await transfer(pc.call, store, pc.pc, NOW)
      assert.deepEqual([...f.disk.keys()].filter((p) => p.startsWith('ai/pc')), [])
      const v = await shown(store, next)
      assert.deepEqual(ids(v.entries), [id(1)])
      assert.equal(await store.book('live').mine(id(1), await store.side(next)), true)
      // Back at the first PC: it has everything already.
      usePcStatus.setState({ state: 'online', pcId: pc.pcId })
      delete pc.over[op]
      await transfer(pc.call, store, pc.pc, NOW + MIN)
      assert.deepEqual(await taken(store, pc.pcId), { runs: [id(1)], entries: [id(1)] })
      assert.deepEqual(ids((await shown(store, pc.pcId)).entries), [id(1)])
      assert.deepEqual(ids((await pc.books.live.read()).entries), [id(1)])
    }
})

test('the app dies anywhere in the transfer: after the restart everything is at the PC once and shown once', async () => {
  for (let n = 0; ; n++) {
    const { f, store } = await phone([1], [2])
    void store
    const pc = await pairedPc()
    let left = n
    const step = <A extends unknown[]>(fn: (...a: A) => Promise<void>) => async (...a: A) => {
      if (left-- <= 0) throw new Error('killed')
      await fn(...a)
    }
    const dying: Files = { ...f, write: step(f.write), rename: step(f.rename), remove: step(f.remove) }
    await transfer(pc.call, createOwnStore(dying), pc.pc, NOW)
    const done = left > 0
    const again = createOwnStore(f)
    assert.deepEqual(ids((await shown(again, pc.pcId)).entries), [id(2)], `killed after ${n} steps`)
    await restart()
    await transfer(pc.call, again, pc.pc, NOW + MIN)
    assert.equal(await again.book('live').hasPc(pc.pcId), true, `killed after ${n} steps`)
    assert.deepEqual(await taken(again, pc.pcId), { runs: [id(1), id(2)], entries: [id(2)] }, `killed after ${n} steps`)
    assert.deepEqual(ids((await shown(again, pc.pcId)).entries), [id(2)])
    assert.deepEqual(ids((await pc.books.live.read()).entries), [id(2)])
    if (done) break
  }
})

test('a book that cannot be read holds up no run; its entries follow', async () => {
  const { f } = await phone([], [1])
  let bad = true
  const store = createOwnStore({ ...f, read: async (p) => (bad && p === 'ai/book-live.txt' ? Promise.reject(new Error('io')) : f.read(p)) })
  const pc = await pairedPc()
  await transfer(pc.call, store, pc.pc, NOW)
  assert.deepEqual(await taken(store, pc.pcId), { runs: [id(1)], entries: [] })
  bad = false
  await transfer(pc.call, store, pc.pc, NOW + MIN)
  assert.deepEqual((await taken(store, pc.pcId)).entries, [id(1)])
})

// ---- The whole way ----

const ok = (text: string): HttpRes => ({
  status: 200, ok: true, json: async () => ({ content: [{ type: 'text', text }], stop_reason: 'end_turn', usage: { input_tokens: 1, output_tokens: 2 } }), text: async () => '', setCookies: []
})
const rate = (r: string) => `Text.\n\nKANDLEOS-RATING: ${r}; HORIZON: SHORT\nKANDLEOS-REASON: The risks weigh more.`

test('a rating on the phone → transfer → the book of the PC → its copy → shown on the phone, while the next run is under way', async () => {
  const store = createOwnStore(memFiles())
  const pc = await pairedPc()
  const o = opts(store, () => usePcStatus.getState().pcId)
  const answers = [ok(rate('Hold')), ok(rate('Underweight')), ok(rate('Underweight'))]
  setHttp(async () => answers.shift()!)
  const start = Math.floor(NOW / DAY - 300) * 86400
  const daily = async (symbol: string) => ({
    symbol, currency: 'USDT', source: 'Binance',
    candles: Array.from({ length: 300 }, (_, i) => ({ time: start + i * 86400, open: 100 + i, high: 101 + i, low: 99 + i, close: 100 + i, volume: 10 }))
  })
  const off = async () => ({ what: 'Zinslage', reason: 'off' })
  const request = { method: 'rating' as const, symbols: ['ETHUSDT'], provider: 'anthropic' as const, model: 'claude-test', followUp: false }
  const a = await runOwn(request, o, { daily, rates: off, now: () => NOW })
  assert.equal(a.bookEntry, true)
  // The next run waits for its prices: neither it nor its missing line stops the transfer.
  let go!: () => void
  const parked = new Promise<void>((r) => (go = r))
  const next = runOwn(request, o, { daily: async (s) => (await parked, daily(s)), rates: off, now: () => NOW + MIN })
  await transfer(pc.call, store, pc.pc, NOW)
  const there = await pc.books.live.read()
  assert.deepEqual(there.entries.map((e) => [e.id, e.from, e.rating]), [[a.id, 'phone', 'Underweight']])
  assert.equal((await pc.io.runOf('ETHUSDT', a.id))?.report, a.report)
  // The PC settles it; the phone shows that, once, in book and list, also with the PC off.
  await pc.books.live.settle(a.id, 5, { ...result(1, 4), id: a.id })
  const view = createAnalysisView({ store, opts: async () => o, pc: pc.call, pcId: () => usePcStatus.getState().pcId, pcReady: () => usePcStatus.getState().state === 'online' })
  for (const state of ['online', 'offline'] as const) {
    usePcStatus.setState({ state })
    const b = await view.book('live')
    assert.deepEqual([ids(b.entries), b.settled.map((s) => s.ret), b.rows.length, b.refused, b.noPc], [[a.id], [4], 1, undefined, undefined])
    assert.deepEqual(ids(await view.list('ETHUSDT')), [a.id])
  }
  go()
  answers.push(ok(rate('Hold')), ok(rate('Buy')), ok(rate('Buy')))
  const b = await next
  usePcStatus.setState({ state: 'online' })
  pc.clock.now = NOW + 2 * MIN
  await transfer(pc.call, store, pc.pc, NOW + 2 * MIN)
  assert.deepEqual(ids((await pc.books.live.read()).entries), [a.id, b.id])
  assert.deepEqual(ids((await view.book('live')).entries).sort(), [a.id, b.id])
})
