import { beforeEach, test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { setHttp, type HttpRes } from '../data/http.ts'
import type { NewAnalysis } from '../main/analysisRun.ts'
import type { BookData, BookEntry, BookSettlement, H } from '../shared/analysis/book.ts'
import { createAnalysisView } from './analysisView.ts'
import type { OwnOpts } from './ownRun.ts'
import { createOwnStore } from './ownStore.ts'
import type { Files } from './storeFile.ts'
import { switchPc, usePcStatus } from '../renderer/src/lib/pcStatus.ts'
import { netError, type Http } from '../data/http.ts'
import { openEnvelope, sealEnvelope, toB64url } from '../shared/link.ts'
import { createLinkClient, watchReach, type Pairing } from './linkClient.ts'
import type { Call } from './remote.ts'

;(globalThis as { __APP_VERSION__?: string }).__APP_VERSION__ = '0.0.0-test'
beforeEach(() => setHttp(async (url) => { throw new Error('unexpected request ' + url) }))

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

const DAY = 86400
const FOLDER = '12345678-1234-1234-1234-123456789abc'
const id = (k: number) => `2026-11-${String(k).padStart(2, '0')}_${k}`
const run = (k: number, over: Record<string, unknown> = {}): NewAnalysis =>
  ({ format: 1, method: 'technical', id: id(k), symbols: ['AAPL'], report: 'r', check: { untagged: 0, mismatched: 0 }, sheet: { method: 'technical', lang: 'de', notes: [], facts: [], gaps: [] }, asOf: 1, createdAt: k, model: 'm', provider: 'anthropic', ...over }) as unknown as NewAnalysis
const entry = (k: number, over: Partial<BookEntry> = {}): BookEntry => ({
  id: id(k), book: 'live', symbol: 'AAPL', asOf: 1000 + k, decidedAt: 2000 + k, baseTime: 1000 + k, timeZone: 'UTC', rating: 'Buy', draft: null, horizon: 'MEDIUM',
  reason: 'because', provider: 'anthropic', model: 'm', source: 'Alpaca', bench: null, benchSource: null, basis: { methods: ['technical'], parts: ['a'], version: 2 }, appVersion: '1', ...over
})
const res = (k: number, ret: number, h: H = 20): BookSettlement => ({ id: id(k), h, entryTime: 1, entry: 100, exitTime: 2, exit: 100 + ret, ret, benchRet: null, excess: null })
const data = (entries: BookEntry[], over: Partial<BookData> = {}): BookData => ({ entries, settled: [], dropped: [], lessons: {}, ...over })
const ids = (xs: { id: string }[]) => xs.map((x) => x.id)

/** A phone with its store, and a PC whose answers `pc.answer` holds by op (a function is called). */
function phone(f = memFiles(), call?: Call) {
  const store = createOwnStore(f)
  usePcStatus.setState({ state: 'online', pcId: 'A' })
  const pcId = () => usePcStatus.getState().pcId
  const pc = { on: true, calls: [] as [string, unknown][], answer: {} as Record<string, unknown> }
  const opts = async () =>
    ({ store, key: async () => 'k', finnhub: () => '', cancelled: () => false, onStep: () => {}, used: { in: 0, out: 0 }, secCache: { read: async () => null, write: async () => {} }, side: async () => ({ pcId: pcId(), refused: new Set(), taken: new Set() }) }) as OwnOpts
  const view = createAnalysisView({
    store,
    opts,
    pc: call ?? (async (op, args) => {
      pc.calls.push([op, args])
      const a = pc.answer[op]
      if (a === undefined) throw new Error('offline')
      return typeof a === 'function' ? a(args) : a
    }),
    pcId,
    pcReady: () => pc.on && usePcStatus.getState().state === 'online'
  })
  const pairedWith = (next: string | null) => switchPc(next, async () => store)
  return { f, store, pc, view, pairedWith }
}

test('list joins own and PC runs by id, newest first, at most 20; own ones carry from: phone', async () => {
  const { store, pc, view } = phone()
  for (const k of [2, 4]) await store.saveRun(run(k), null)
  // 4 is on both; a broken one and one of another value are left out.
  pc.answer['analysis.list'] = [run(4), run(3), run(1), { id: 'x' }, null, run(9, { symbols: ['MSFT'] })]
  const l = await view.list('AAPL')
  assert.deepEqual(l.map((a) => [a.id, a.from, a.atPc]), [[id(4), 'phone', true], [id(3), undefined, true], [id(2), 'phone', false], [id(1), undefined, true]])
  pc.answer['analysis.list'] = Array.from({ length: 20 }, (_, i) => run(10 + i))
  assert.deepEqual(ids(await view.list('AAPL')), Array.from({ length: 20 }, (_, i) => id(29 - i)))
  await store.saveRun(run(5, { method: 'watchlist', folderId: FOLDER }), null)
  pc.answer['analysis.listFolder'] = [run(6, { method: 'watchlist', folderId: FOLDER }), run(7)]
  assert.deepEqual(ids(await view.listFolder(FOLDER)), [id(6), id(5)])
  // The names become file paths.
  pc.calls = []
  assert.deepEqual([await view.list('../x'), await view.listFolder('../x'), pc.calls], [[], [], []])
})

test('PC off: the runs once loaded are still listed; never loaded: own ones only', async () => {
  const { store, pc, view } = phone()
  await store.saveRun(run(2), null)
  pc.answer['analysis.list'] = [run(3)]
  const on = await view.list('AAPL')
  pc.on = false
  pc.calls = []
  assert.deepEqual(await view.list('AAPL'), on)
  await store.saveRun(run(4, { symbols: ['MSFT'] }), null)
  assert.deepEqual(ids(await view.list('MSFT')), [id(4)])
  assert.deepEqual(pc.calls, [])
})

test('an empty list means there is none: never when the PC could not be asked', async () => {
  const { pc, view, pairedWith } = phone()
  pc.on = false
  await assert.rejects(view.list('AAPL'))
  pc.on = true
  for (const bad of [undefined, { error: 'x' }, [{ id: 'x' }], () => Promise.reject(new Error('EIO'))]) {
    pc.answer['analysis.list'] = bad
    await assert.rejects(view.list('AAPL'))
  }
  pc.answer['analysis.list'] = []
  assert.deepEqual(await view.list('AAPL'), [])
  // A PC app that has no such analysis at all has none; nor has a phone without a PC.
  pc.answer['analysis.list'] = () => Promise.reject(new Error('unknown-op'))
  assert.deepEqual(await view.list('AAPL'), [])
  await pairedWith(null)
  assert.deepEqual(await view.list('AAPL'), [])
})

test('what the PC just sent is shown even when its copy cannot be written', async () => {
  const f = memFiles()
  const { pc, view } = phone({ ...f, write: async () => { throw new Error('disk full') } })
  pc.answer['analysis.list'] = [run(3)]
  assert.deepEqual(ids(await view.list('AAPL')), [id(3)])
})

test('a late answer of the old PC is not kept after pairing with another', async () => {
  for (const next of ['B', null]) {
    const { f, store, pc, view, pairedWith } = phone()
    pc.answer['analysis.list'] = [run(1)]
    pc.answer['analysis.book'] = data([entry(1)])
    await view.list('AAPL')
    await view.book('live')
    assert.equal((await store.saved('AAPL', id(1), 'A'))?.id, id(1))
    let answer!: () => void
    const late = new Promise<void>((r) => (answer = r))
    pc.answer['analysis.list'] = () => late.then(() => [run(2)])
    pc.answer['analysis.book'] = () => late.then(() => data([entry(2)]))
    const [l, b] = [view.list('AAPL').catch(() => []), view.book('live')]
    await new Promise((r) => setImmediate(r))
    // The answer comes while the copies are being cleared.
    const switched = pairedWith(next)
    answer()
    await switched
    assert.deepEqual([await l, (await b).entries], [[], []])
    assert.deepEqual([...f.disk.keys()], [])
    for (const k of [1, 2]) assert.equal(await store.saved('AAPL', id(k), next), null)
  }
})

test('the book is the same with the PC on and just after it went off', async () => {
  const { store, pc, view } = phone()
  const own = store.book('live')
  for (const k of [1, 2]) await own.add(entry(k))
  await own.forRun({ pcId: null, refused: new Set(), taken: new Set() }).book.settle(id(1), 20, res(1, 5))
  // Broken lines, and one of another book: the rest of the answer counts.
  pc.answer['analysis.book'] = { ...data([entry(1), entry(3), null as never, { id: 'x' } as never, entry(4, { book: 'replay' })], { settled: [null as never, res(1, 3), res(3, 9)], dropped: [null as never], lessons: { x: null as never } }), rows: [], noSource: [] }
  const on = await view.book('live')
  assert.deepEqual(ids(on.entries).sort(), [id(1), id(2), id(3)])
  assert.deepEqual(on.settled.map((s) => [s.id, s.ret]), [[id(1), 3], [id(3), 9]])
  assert.equal(on.noPc, undefined)
  pc.on = false
  assert.deepEqual(await view.book('live'), on)
  // No book at all as an answer: the copy stays.
  pc.on = true
  pc.answer['analysis.book'] = 'nonsense'
  assert.deepEqual(await view.book('live'), on)
})

test('a book without the PC\'s part says so, but only while paired with a PC that has one', async () => {
  const { store, pc, view, pairedWith } = phone()
  await store.book('live').add(entry(1))
  pc.on = false
  const b = await view.book('live')
  assert.deepEqual([ids(b.entries), b.noPc], [[id(1)], true])
  pc.on = true
  pc.answer['analysis.book'] = () => Promise.reject(new Error('unknown-op'))
  assert.equal((await view.book('live')).noPc, undefined)
  await pairedWith(null)
  assert.equal((await view.book('live')).noPc, undefined)
})

test('replay book without the PC fails with its reason; live and test never do', async () => {
  const { pc, view } = phone()
  pc.on = false
  for (const f of [view.book, view.settle]) {
    await assert.rejects(f('replay'), /Nur mit dem PC möglich|Only possible with the PC/)
    for (const k of ['live', 'test'] as const) assert.deepEqual((await f(k)).entries, [])
  }
  pc.on = true
  await assert.rejects(view.book('replay'), /Nur mit dem PC möglich|Only possible with the PC/)
  pc.answer['analysis.book'] = data([entry(1, { book: 'replay' }), entry(2)], { settled: [res(1, 2)] })
  const b = await view.book('replay')
  assert.deepEqual([ids(b.entries), b.rows.length], [[id(1)], 1])
})

test('settle asks the PC for its entries and settles only the others here', async () => {
  const { store, pc, view } = phone()
  const now = Math.floor(Date.now() / 1000 / DAY) * DAY
  const crypto = { symbol: 'ETHUSDT', source: 'Binance', baseTime: now - 40 * DAY }
  for (const k of [1, 2]) await store.book('live').add(entry(k, crypto))
  pc.answer['analysis.settle'] = data([entry(1, crypto)], { settled: [res(1, 3)] })
  const bars = Array.from({ length: 60 }, (_, i) => [(now - (59 - i) * DAY) * 1000, 100, 101, 99, 100 + i, 1])
  setHttp(async () => ({ status: 200, ok: true, json: async () => bars, text: async () => '', setCookies: [] }) as HttpRes)
  const b = await view.settle('live')
  assert.deepEqual(b.settled.map((s) => [s.id, s.h]), [[id(1), 20], [id(2), 5], [id(2), 20]])
})

test('giveUp of a PC entry goes to the PC; with the PC off it says so and writes nothing', async () => {
  const { f, store, pc, view } = phone()
  for (const k of [1, 2]) await store.book('live').add(entry(k))
  pc.answer['analysis.book'] = data([entry(1)])
  pc.answer['analysis.giveUp'] = true
  await view.book('live')
  pc.calls = []
  const before = new Map(f.disk)
  assert.equal(await view.giveUp('live', id(1)), true)
  assert.deepEqual(pc.calls, [['analysis.giveUp', { kind: 'live', id: id(1) }]])
  pc.on = false
  await assert.rejects(view.giveUp('live', id(1)), /PC nicht erreichbar|PC not reachable/)
  assert.deepEqual(f.disk, before)
  // An entry of the phone alone needs no PC.
  assert.equal(await view.giveUp('live', id(2)), true)
  assert.equal(pc.calls.length, 1)
})

test('beforePairing gives up waiting after 15 s and still names the open stock entries', async (ctx) => {
  const { store, pc, view } = phone()
  // One the old PC has counts too: with that pairing its state goes, and the new PC gets the entry from here.
  for (const k of [1, 2]) await store.book('live').add(entry(k))
  await store.book('test').add(entry(3, { book: 'test' }))
  await store.book('live').add(entry(4, { symbol: 'ETHUSDT', source: 'Binance' }))
  await store.book('live').setPc('A', data([entry(1)]))
  const asked: string[] = []
  setHttp((url) => (asked.push(url), new Promise(() => {})))
  ctx.mock.timers.enable({ apis: ['setTimeout'] })
  let open: number | null = null
  const done = view.beforePairing().then((n) => (open = n))
  const settle = async () => { for (let i = 0; i < 50; i++) await new Promise((r) => setImmediate(r)) }
  await settle()
  ctx.mock.timers.tick(14_900)
  await settle()
  assert.equal(open, null)
  ctx.mock.timers.tick(200)
  await done
  assert.equal(open, 3)
  // Prices only: no model, and nothing of the PC.
  assert.ok(asked.length > 0 && asked.every((u) => !/anthropic|openai/.test(u)))
  assert.deepEqual(pc.calls, [])
})

test('beforePairing settles what is due, also what the old PC left open; the PC\'s state still leads while paired', async () => {
  const { store, view, pairedWith } = phone()
  const now = Math.floor(Date.now() / 1000 / DAY) * DAY
  const crypto = { symbol: 'ETHUSDT', source: 'Binance', baseTime: now - 40 * DAY }
  await store.book('live').add(entry(1, crypto))
  await store.book('live').setPc('A', data([entry(1, crypto)]))
  const bars = Array.from({ length: 60 }, (_, i) => [(now - (59 - i) * DAY) * 1000, 100, 101, 99, 100 + i, 1])
  setHttp(async () => ({ status: 200, ok: true, json: async () => bars, text: async () => '', setCookies: [] }) as HttpRes)
  assert.equal(await view.beforePairing(), 0)
  const settled = async (pcId: string | null) => (await store.book('live').view({ pcId, refused: new Set(), taken: new Set() })).settled.map((s) => s.h)
  assert.deepEqual(await settled('A'), [])
  await pairedWith(null)
  assert.deepEqual(await settled(null), [5, 20])
})

/** A phone on the real link client: its PC at two addresses answers `answers` (op → result, ms), or nothing at all once `gone`. */
function linked(answers: Record<string, [unknown, number]>) {
  const key = new Uint8Array(32).fill(3)
  let pairing: Pairing | null = { pcId: 'A', pcName: 'PC', addrs: ['10.0.0.1', '10.0.0.2'], port: 1, deviceId: 'dev', key: toB64url(key), lastCtr: 0 }
  const pc = { gone: false, ops: [] as string[], limits: [] as number[] }
  const after = (ms: number) => new Promise<void>((r) => setTimeout(r, ms))
  const http: Http = async (url, init) => {
    pc.limits.push(init.timeoutMs!)
    const o = await openEnvelope(key, JSON.parse(init.body!), 0, 'req')
    if (!o.ok) throw new Error('bad test key')
    const [res, ms] = answers[String(o.body.op)] ?? [{}, 0]
    if (pc.gone || url.includes('10.0.0.2') || ms > init.timeoutMs!) {
      await after(init.timeoutMs!)
      throw netError('timeout', 'SocketTimeoutException')
    }
    pc.ops.push(String(o.body.op))
    await after(ms)
    const out = await sealEnvelope(key, 'dev', { ctr: o.body.ctr, op: o.body.op, res }, 'res')
    return { status: 200, ok: true, json: async () => out, text: async () => '', setCookies: [] }
  }
  const client = createLinkClient({ http, load: async () => pairing, save: async (p) => void (pairing = p), onRemoved: async () => {} })
  const call = watchReach(client.call, (there) => usePcStatus.setState({ state: there ? 'online' : 'offline' }), () => usePcStatus.getState().pcId)
  return { pc, call }
}
const realTimeout = globalThis.setTimeout
/** Made-up time until `p` ends, in ms. Sealing takes real time, so each step waits a little. */
async function msUntil(ctx: TestContext, p: Promise<unknown>): Promise<number> {
  let done = false
  void p.finally(() => (done = true)).catch(() => {})
  let ms = 0
  for (; !done && ms < 600_000; ms += 100) {
    await new Promise((r) => realTimeout(r, 2))
    if (!done) ctx.mock.timers.tick(100)
  }
  return ms
}

test('the PC is gone without a word: list and book come from the copy within seconds, and nothing long goes to it any more', async (ctx) => {
  ctx.mock.timers.enable({ apis: ['setTimeout'] })
  const { pc, call } = linked({ 'analysis.list': [[run(3)], 10], 'analysis.book': [data([entry(3)]), 10] })
  const { store, view } = phone(memFiles(), call)
  await store.book('live').add(entry(1, { symbol: 'ETHUSDT', source: 'Binance', baseTime: Math.floor(Date.now() / 1000 / DAY) * DAY - 40 * DAY }))
  await msUntil(ctx, Promise.all([view.list('AAPL'), view.book('live')]))
  assert.deepEqual(pc.ops, ['hello', 'analysis.list', 'hello', 'analysis.book'])
  pc.gone = true
  pc.limits = []
  // What the KI menu asks first, then the panel opened over it.
  for (const op of ['hello', 'agents.status', 'agents.keys', 'agents.job']) void call(op).catch(() => {})
  const shown = Promise.all([view.list('AAPL'), view.book('live'), call('analysis.coverage', {}, 15_000).catch(() => null)])
  const ms = await msUntil(ctx, shown)
  assert.ok(ms <= 6000, `${ms} ms`)
  const [l, b] = await shown
  assert.deepEqual([ids(l), ids(b.entries).sort(), usePcStatus.getState().state], [[id(3)], [id(1), id(3)], 'offline'])
  // What Book.tsx does next: the phone's own due entry is settled at once, the PC is left alone.
  const now = Math.floor(Date.now() / 1000 / DAY) * DAY
  const bars = Array.from({ length: 60 }, (_, i) => [(now - (59 - i) * DAY) * 1000, 100, 101, 99, 100 + i, 1])
  setHttp(async () => ({ status: 200, ok: true, json: async () => bars, text: async () => '', setCookies: [] }) as HttpRes)
  const settled = view.settle('live')
  assert.ok((await msUntil(ctx, settled)) <= 1500)
  assert.deepEqual((await settled).settled.map((s) => [s.id, s.h]), [[id(1), 5], [id(1), 20]])
  assert.ok(pc.limits.length > 0 && pc.limits.every((x) => x === 4000), String(pc.limits))
})

test('a PC that takes 50 s to settle stays reachable and its answer counts', async (ctx) => {
  ctx.mock.timers.enable({ apis: ['setTimeout'] })
  const { call } = linked({ 'analysis.settle': [data([entry(3)], { settled: [res(3, 4)] }), 50_000] })
  const { view } = phone(memFiles(), call)
  const settled = view.settle('live')
  const ms = await msUntil(ctx, settled)
  assert.ok(ms >= 50_000 && ms < 55_000, `${ms} ms`)
  assert.deepEqual([(await settled).settled.length, usePcStatus.getState().state], [1, 'online'])
})
