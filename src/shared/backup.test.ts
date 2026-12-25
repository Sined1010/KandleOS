import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { saveRunIfNew, storedRuns } from '../main/analysisFiles.ts'
import type { NewAnalysis } from '../main/analysisRun.ts'
import { backupName, importedStore, MAX_BACKUP_BYTES, parseBackup, pcBackup, PHONE_BACKUP_BYTES, phoneBackup, summaryOf, type Backup, type StoredRun } from './backup.ts'
import { checkAnalyses, checkAnalysis } from './savedAnalysis.ts'

const analysis = {
  id: '2026-10-23_1761220000000',
  symbol: 'AAPL',
  ticker: 'AAPL',
  date: '2026-10-23',
  createdAt: 1761220000000,
  durationSec: 300,
  provider: 'anthropic',
  deepModel: 'claude-opus-5-5',
  quickModel: 'claude-sonnet-5',
  analysts: ['market'],
  rating: 'Hold',
  reports: { decision: '**Rating**: Hold' },
  stats: { calls: 1, tokensIn: 2, tokensOut: 3 }
}
const backup = (over: Record<string, unknown> = {}) =>
  JSON.stringify({ app: 'KandleOS', format: 1, appVersion: '0.1.0', exportedAt: '2026-10-23T10:00:00.000Z', store: { state: { folders: [] }, version: 4 }, analyses: [analysis], keys: null, ...over })

test('a backup is parsed only when it looks like one', () => {
  const ok = parseBackup(backup())
  assert.equal(ok.analyses.length, 1)
  assert.equal(ok.store?.version, 4)
  assert.equal(parseBackup(backup({ store: null })).store, null)
  for (const bad of ['nope', '[]', backup({ app: 'Other' }), backup({ format: 2 }), backup({ store: { state: [], version: 4 } }), backup({ analyses: {} })])
    assert.throws(() => parseBackup(bad), bad.slice(0, 60))
})

test('a backup store the app would trip over, or from a newer version, is refused', () => {
  for (const store of [{ state: { folders: 5 }, version: 8 }, { state: {}, version: 9 }, { state: {}, version: -3 }])
    assert.throws(() => parseBackup(backup({ store })), JSON.stringify(store))
  assert.throws(() => parseBackup(backup({ store: { state: {}, version: 9 } })), /newer|neueren/)
})

test('a backup store the phone sync could not carry is refused (every sync would fail; audit run-2, 08.12.)', () => {
  const f = (symbols: string[], id = 'f') => ({ folders: [{ id, name: 'x', symbols, collapsed: false }] })
  for (const state of [f(['A B']), f(['A'.repeat(41)]), f(['AAPL'], 'a:b'), { names: { 'a:b': 'x' } }, { names: { AAPL: 'x'.repeat(300_001) } }])
    assert.throws(() => parseBackup(backup({ store: { state, version: 8 } })), JSON.stringify(state).slice(0, 80))
  assert.ok(parseBackup(backup({ store: { state: { ...f(['AAPL', 'BTCUSDT']), names: { AAPL: 'Apple' } }, version: 8 } })).store)
  // Before v4 drawings were kept per symbol, a key the sync does not use: such a backup still comes in.
  assert.ok(parseBackup(backup({ store: { state: { symbol: 'AAPL', drawings: { AAPL: [{ id: 'd', type: 'hline' }] } }, version: 3 } })).store)
})

test('drawings, charts, alarms and an old flat watchlist must fit the phone sync too (audit 08.12., F1/F2)', () => {
  const alarm = (id: string) => ({ id, symbol: 'AAPL', kind: 'price', price: 1, above: true, active: true, createdAt: 1 })
  for (const store of [
    // A drawing on a tab that does not exist is hidden, so it could never be deleted by hand: too big a one is refused.
    { state: { drawings: { 'zz:AAPL': [{ id: 'd', type: 'hline', price: 1, junk: 'x'.repeat(300_001) }] } }, version: 8 },
    { state: { alarms: [{ ...alarm('a1'), junk: 'x'.repeat(300_001) }] }, version: 8 },
    { state: { alarms: [alarm('a 1')] }, version: 8 },
    // v1 kept a flat watchlist; migrate turns it into folders after this check.
    { state: { watchlist: ['A B'] }, version: 1 }
  ])
    assert.throws(() => parseBackup(backup({ store })), JSON.stringify(store).slice(0, 80))
  const ok = {
    drawings: { 't:AAPL': [{ id: 'd', type: 'trend', p1: { time: 1, price: 1 }, p2: { time: 2, price: 2 } }] },
    charts: [{ id: 'c1', name: 'x', symbol: 'AAPL', timeframe: '1D', drawings: [{ id: 'd', type: 'hline', price: 1 }] }],
    alarms: [alarm('a1')]
  }
  assert.deepEqual(parseBackup(backup({ store: { state: ok, version: 8 } })).store!.state, ok)
  // Drawings under a symbol no key allows go alone, with their tab: the device's own backup may hold such a tab from an older file.
  const hline = [{ id: 'd', type: 'hline', price: 1 }]
  const tabs = [{ id: 't', symbol: 'AAPL', timeframe: '1D', range: null }, { id: 'u', symbol: 'BINANCE:BTC', timeframe: '1D', range: null }]
  const odd = parseBackup(backup({ store: { state: { ...ok, tabs, drawings: { ...ok.drawings, 'u:BINANCE:BTC': hline, 'zz:A B': hline } }, version: 8 } })).store!.state as Record<string, unknown>
  assert.deepEqual([odd.drawings, odd.tabs], [ok.drawings, [tabs[0]]])
  assert.deepEqual((parseBackup(backup({ store: { state: { drawings: { 'A B': hline, 'BINANCE:BTC': hline, AAPL: hline } }, version: 3 } })).store!.state as Record<string, unknown>).drawings, { AAPL: hline })
  assert.ok(parseBackup(backup({ store: { state: { watchlist: ['AAPL', 'BTCUSDT'] }, version: 1 } })).store)
})

test('a backup store cannot bring a Finnhub key past the password', () => {
  const parsed = parseBackup(backup({ store: { state: { folders: [], finnhubKey: 'evil123' }, version: 2 } }))
  assert.deepEqual(parsed.store, { state: { folders: [] }, version: 2 })
})

test('analyses keep checked Chronos and structured results; old ones stay as they are', () => {
  assert.deepEqual(checkAnalysis(analysis), analysis)
  const chronos = { skipped: 'declined' }
  const structured = { decision: { rating: 'Buy', priceTarget: 200, timeHorizon: null } }
  assert.deepEqual(checkAnalysis({ ...analysis, chronos, structured }), { ...analysis, chronos, structured })
  // A broken extra drops only that field.
  assert.deepEqual(checkAnalysis({ ...analysis, chronos: { skipped: 'nope' }, structured: 'x' }), analysis)
})

test('the forecast archive is optional and dropped when it is not text', () => {
  assert.equal(parseBackup(backup()).archive, undefined)
  const ok = parseBackup(backup({ archive: { archive: '{"entry":{}}\n', summary: {} } }))
  assert.equal(ok.archive?.archive, '{"entry":{}}\n')
  const bad = parseBackup(backup({ archive: { archive: 42, summary: {} } }))
  assert.equal(bad.archive, undefined)
  assert.equal(bad.app, 'KandleOS')
})

test('practice text is kept; a non-string practice is dropped', () => {
  assert.equal(parseBackup(backup()).practice, undefined)
  assert.equal(parseBackup(backup({ practice: '{"v":1}\n' })).practice, '{"v":1}\n')
  assert.equal(parseBackup(backup({ practice: 42 })).practice, undefined)
})

test('checkAnalyses keeps only valid analyses of a list, up to the limit', () => {
  assert.deepEqual(checkAnalyses({ evil: 1 }), [])
  assert.deepEqual(checkAnalyses([analysis, { ...analysis, reports: null }, 5, null]), [analysis])
  assert.equal(checkAnalyses([analysis, analysis, analysis], 2).length, 2)
})

test('analyses that would write outside their folder are dropped, extra fields are not copied', () => {
  for (const bad of [{ id: '../../evil' }, { id: '2026-10-23_1/../../x' }, { symbol: '../KEYS' }, { symbol: 'A/B' }, { provider: 'evil' }, { reports: { a: 1 } }])
    assert.equal(checkAnalysis({ ...analysis, ...bad }), null, JSON.stringify(bad))
  const clean = checkAnalysis({ ...analysis, extra: 'x' })
  assert.ok(clean && !('extra' in clean))
  assert.equal(parseBackup(backup({ analyses: [analysis, { ...analysis, id: '../x' }] })).analyses.length, 1)
})

test('a backup cannot point the analysis at a foreign Ollama server; the local default comes along', () => {
  const store = (ollamaUrl: string) => ({ state: { agentsConfig: { provider: 'ollama', ollamaUrl } }, version: 8 })
  const url = (v: string) => (parseBackup(backup({ store: store(v) }))?.store?.state.agentsConfig as { ollamaUrl?: string } | undefined)?.ollamaUrl
  assert.equal(url('http://attacker.example:11434'), undefined)
  assert.equal(url('http://192.168.1.20:11434'), undefined)
  assert.equal(url('http://localhost:11434'), 'http://localhost:11434')
  assert.equal(url('http://127.0.0.1:11434'), 'http://127.0.0.1:11434')
})

test('a backup cannot point the analysis at a foreign LM Studio server either', () => {
  const store = (lmstudioUrl: string) => ({ state: { agentsConfig: { provider: 'lmstudio', lmstudioUrl } }, version: 8 })
  const url = (v: string) => (parseBackup(backup({ store: store(v) }))?.store?.state.agentsConfig as { lmstudioUrl?: string } | undefined)?.lmstudioUrl
  assert.equal(url('http://evil:1234'), undefined)
  assert.equal(url('http://localhost:1234'), 'http://localhost:1234')
  assert.equal(url('http://localhost:1234/v1'), 'http://localhost:1234/v1')
})

test('parseBackup keeps aiAnalyses and decisions', () => {
  const p = parseBackup(backup({ aiAnalyses: [{ id: 'x' }], decisions: { live: 'a\n', test: '' } }))
  assert.deepEqual(p.aiAnalyses, [{ id: 'x' }])
  assert.deepEqual(p.decisions, { live: 'a\n', test: '' })
})

test('a decisions part that is not a string per known kind rejects the file', () => {
  for (const decisions of [{ live: 5 }, { other: 'x' }, [], 'x', null])
    assert.throws(() => parseBackup(backup({ decisions })), JSON.stringify(decisions))
  assert.throws(() => parseBackup(backup({ aiAnalyses: {} })))
})

test('more than 10 000 aiAnalyses rejects the file', () => {
  assert.throws(() => parseBackup(backup({ aiAnalyses: new Array(10_001).fill({}) })))
  assert.equal(parseBackup(backup({ aiAnalyses: new Array(10_000).fill({}) })).aiAnalyses?.length, 10_000)
})

test('an old backup without both parts still loads', () => {
  const p = parseBackup(backup())
  assert.equal(p.aiAnalyses, undefined)
  assert.equal(p.decisions, undefined)
})


// ── One file for PC and phone (spec 22.12.) ──

const file = (state: Record<string, unknown>, over: Record<string, unknown> = {}, version = 8) => backup({ store: { state, version }, analyses: [], ...over })
const own = (state: Record<string, unknown>) => JSON.stringify({ state, version: 8 })
const folder = (id: string) => ({ id, name: id, symbols: ['AAPL'], collapsed: false })

const aiRun = (id: string, over: Record<string, unknown> = {}) => ({ id, ...over }) as unknown as NewAnalysis
const bytes = (s: string) => Buffer.byteLength(s)
/** As the phone hands them in, the newest first; `read` gets the number of each that is read. */
const kept = (runs: (NewAnalysis | null)[], read: number[] = []): StoredRun[] => runs.map((a, i) => ({ size: null, text: async () => (read.push(i), a && JSON.stringify(a)) }))
const idsOf = (text: string) => (parseBackup(text).aiAnalyses as { id: string }[]).map((a) => a.id)

test('a phone file brings runs and the live/test book, nothing else that lives on the PC', async () => {
  const store = JSON.stringify({ state: { folders: [], sync: { stamps: {}, seen: {}, bases: { pc: [] } } }, version: 8 })
  const { text, left } = await phoneBackup(store, '1.2.0', new Date('2026-12-22T10:00:00Z'), { runs: kept([aiRun('2026-12-02_2'), aiRun('2026-12-01_1')]), decisions: { live: 'a\n', test: 'b\n' }, restored: ['2026-12-01_1'] })
  assert.equal(left, 0)
  const v = JSON.parse(text)
  for (const k of ['archive', 'practice']) assert.ok(!(k in v), k)
  assert.ok(!('sync' in v.store.state))
  const b64 = 'AAAA'
  const keys = { kdf: 'scrypt', n: 2 ** 15, r: 8, p: 1, salt: b64, iv: b64, tag: b64, data: b64 }
  // Even if someone wrote the rest in.
  const b = parseBackup(JSON.stringify({ ...v, analyses: [analysis], keys, archive: { archive: '', summary: {} }, practice: '', decisions: { ...v.decisions, replay: 'c\n' } }))
  assert.deepEqual(b, {
    app: 'KandleOS', format: 1, from: 'phone', appVersion: '1.2.0', exportedAt: '2026-12-22T10:00:00.000Z', store: { state: { folders: [] }, version: 8 }, analyses: [], keys: null,
    aiAnalyses: [{ id: '2026-12-02_2' }, { id: '2026-12-01_1' }], decisions: { live: 'a\n', test: 'b\n' }, restored: ['2026-12-01_1']
  })
  assert.equal(summaryOf(b).analyses, 2)
  assert.equal(backupName(b.exportedAt), 'KandleOS-Sicherung-2026-12-22.json')
  // A mark that cannot be read would turn restored runs into own ones, which go to the PC.
  assert.throws(() => parseBackup(JSON.stringify({ ...v, restored: 'x' })))
  // A phone file from before the analyses.
  const { aiAnalyses: _a, decisions: _d, restored: _r, ...old } = v
  const o = parseBackup(JSON.stringify(old))
  assert.deepEqual([o.from, o.aiAnalyses, o.decisions, o.restored], ['phone', undefined, undefined, undefined])
})

test('over the phone limit: the book and the newest runs stay, left names the rest, which is not even read; the file loads again', async () => {
  // Two bytes per letter: counted as characters, all ten would seem to fit. One cannot be read.
  const runs = Array.from({ length: 10 }, (_, i) => aiRun(`2026-12-0${i}_${i}`, { report: 'ä'.repeat(1.5 * 1024 * 1024) })).reverse()
  const read: number[] = []
  const ai = { runs: kept([...runs.slice(0, 2), null, ...runs.slice(2), aiRun('2026-11-01_1')], read), decisions: { live: 'book\n' }, restored: [] }
  const { text, left, unread } = await phoneBackup(own({ folders: [] }), '1.2.0', new Date(), ai)
  assert.deepEqual([left, unread], [5, 1])
  // The seventh does not fit any more: nothing after it is loaded.
  assert.deepEqual(read, [0, 1, 2, 3, 4, 5, 6, 7])
  assert.ok(bytes(text) <= PHONE_BACKUP_BYTES)
  assert.deepEqual(idsOf(text), ['2026-12-09_9', '2026-12-08_8', '2026-12-07_7', '2026-12-06_6', '2026-12-05_5', '2026-12-04_4'])
  assert.equal(parseBackup(text).decisions?.live, 'book\n')
  // Too big without a single run, but the PC and the phone still read it: all runs are left out, none is read.
  const wide = await phoneBackup(own({ folders: [], junk: 'x'.repeat(PHONE_BACKUP_BYTES) }), '1.2.0', new Date(), { ...ai, runs: kept([runs[0]], read) })
  assert.deepEqual([wide.left, idsOf(wide.text), read.length], [1, [], 8])
  await assert.rejects(phoneBackup(own({ folders: [], junk: 'x'.repeat(MAX_BACKUP_BYTES) }), '1.2.0', new Date(), ai), /50 MB/)
})

test('the PC over 50 MB: raw archive goes first, then the oldest phone runs, then the oldest others; none is read that cannot fit, none twice', async () => {
  const MB = 1024 * 1024
  const root = await mkdtemp(join(tmpdir(), 'kandleos-backup-'))
  let read: string[] = []
  const pc = async (runs: NewAnalysis[], over: Partial<Backup> = {}) => {
    const dir = join(root, String(Math.random()))
    for (const a of runs) assert.ok(await saveRunIfNew(dir, a))
    read = []
    const stored = (await storedRuns(dir)).runs.map((r) => ({ ...r, text: () => (read.push((r as unknown as { id: string }).id.slice(0, -5)), r.text()) }))
    const b: Backup = { app: 'KandleOS', format: 1, appVersion: '1.2.0', exportedAt: '', store: null, analyses: [], keys: null, archive: { archive: 'x'.repeat(15 * MB), summary: { a: 1 } }, aiAnalyses: [], ...over, decisions: { live: 'b\n' } }
    const made = await pcBackup(b, stored)
    // As one JSON.stringify of the whole would give it, and no more than fits.
    assert.equal(made.text, JSON.stringify(JSON.parse(made.text)))
    assert.deepEqual(Object.keys(JSON.parse(made.text)), Object.keys(b).filter((k) => b[k as 'practice'] !== undefined))
    assert.ok(bytes(made.text) <= MAX_BACKUP_BYTES)
    return made
  }
  const run = (id: string, mb: number, over = {}) =>
    aiRun(id, { format: 1, method: 'technical', symbols: ['AAPL'], report: 'x'.repeat(mb * MB), check: { untagged: 0, mismatched: 0 }, sheet: { method: 'technical', lang: 'de', notes: [], facts: [], gaps: [] }, asOf: 1, createdAt: 1, model: 'm', provider: 'anthropic', ...over })
  const phone = { from: 'phone', gotAt: 5 }
  const small = await pc([run('2026-12-01_1', 1)])
  assert.deepEqual([small.left, small.noArchive, parseBackup(small.text).archive?.archive.length], [0, false, 15 * MB])
  const noArchive = await pc([run('2026-12-01_1', 20), run('2026-12-02_2', 20, phone)])
  assert.deepEqual([noArchive.left, noArchive.noArchive, idsOf(noArchive.text).length, parseBackup(noArchive.text).archive], [0, true, 2, { archive: '', summary: { a: 1 } }])
  // The PC's own old runs outlast newer ones from the phone.
  const cut = await pc([run('2026-12-01_1', 20), run('2026-12-02_2', 20), run('2026-12-03_3', 4, phone), run('2026-12-04_4', 4, phone), run('2026-12-05_5', 4, phone)].reverse())
  assert.deepEqual([cut.left, idsOf(cut.text)], [1, ['2026-12-02_2', '2026-12-01_1', '2026-12-05_5', '2026-12-04_4']])
  assert.deepEqual(read, idsOf(cut.text))
  const own = await pc([run('2026-12-01_1', 20), run('2026-12-02_2', 20), run('2026-12-03_3', 20), run('2026-12-04_4', 1, phone)])
  assert.deepEqual([own.left, idsOf(own.text)], [1, ['2026-12-03_3', '2026-12-02_2', '2026-12-04_4']])
  // Too big without a single run: an error, not a file that never loads.
  await assert.rejects(pc([run('2026-12-01_1', 1)], { practice: 'x'.repeat(51 * MB) }), /50 MB/)
  // To the byte: two-byte letters, and a run that fits exactly.
  const none = bytes((await pc([], { archive: undefined })).text)
  const last = (over: number) => {
    const a = run('2026-12-01_1', 0)
    return { ...a, report: 'ä' + 'x'.repeat(MAX_BACKUP_BYTES - none - 1 - bytes(JSON.stringify(a)) - 2 + over) }
  }
  const [fits, over] = [await pc([last(0)], { archive: undefined }), await pc([last(1)], { archive: undefined })]
  assert.deepEqual([fits.left, fits.noArchive, over.left, over.noArchive], [0, false, 1, false])
  await rm(root, { recursive: true })
})

test('the sync memory of a file never comes in; the own one stays', () => {
  const sync = { stamps: { a: 1 }, seen: {}, bases: {} }
  const b = parseBackup(file({ folders: [], sync: { stamps: { evil: 9 }, seen: {}, bases: {} } }))
  assert.ok(!('sync' in b.store!.state))
  assert.deepEqual(JSON.parse(importedStore(b, own({ folders: [], sync }), 'pc')!).state.sync, sync)
  assert.ok(!('sync' in JSON.parse(importedStore(b, null, 'pc')!).state))
})

test('each pair of devices takes what the design lists', () => {
  const state = { folders: [folder('F')], posAccount: 5, stockSource: 'yahoo', yahooExtra: true }
  const mine = own({ folders: [folder('E')], pinned: ['AAPL'], alarms: [{ id: 'old' }], posAccount: 9, stockSource: 'none' })
  for (const [from, on, account, source, extra] of [
    ['pc', 'pc', 5, 'yahoo', true],
    ['phone', 'phone', 5, 'none', undefined],
    ['pc', 'phone', 9, 'none', undefined],
    ['phone', 'pc', 9, 'none', undefined]
  ] as const) {
    const out = JSON.parse(importedStore(parseBackup(file(state, from === 'phone' ? { from } : {})), mine, on)!).state
    const what = `${from} → ${on}`
    assert.deepEqual(out.folders.map((f: { id: string }) => f.id), ['F'], what)
    // A part the file does not have must not stay from before: the app fills in its default.
    assert.ok(!('alarms' in out) && !('pinned' in out), what)
    assert.deepEqual([out.posAccount, out.stockSource, out.yahooExtra], [account, source, extra], what)
  }
})

test('an old PC file keeps its version for the phone, so its drawings are converted there', () => {
  const drawings = { AAPL: [{ id: 'd', type: 'hline', price: 1 }] }
  const out = JSON.parse(importedStore(parseBackup(file({ symbol: 'AAPL', drawings }, {}, 3)), own({ tabs: [{ id: 't', symbol: 'X' }], posAccount: 9 }), 'phone')!)
  assert.equal(out.version, 3)
  assert.deepEqual(out.state.drawings, drawings)
  assert.ok(!('tabs' in out.state))
  assert.equal(out.state.posAccount, 9)
})

test('an unreadable own store does not stop the import', () => {
  for (const mine of ['{kaputt', '[]', '{"state":{"folders":5},"version":8}', null])
    assert.deepEqual(JSON.parse(importedStore(parseBackup(file({ folders: [folder('F')] })), mine, 'phone')!).state, { folders: [folder('F')] }, String(mine))
  assert.equal(importedStore(parseBackup(backup({ store: null })), null, 'pc'), null)
})

test('the summary names what is in the file; an unknown origin counts as the PC', () => {
  const s = summaryOf(parseBackup(file({ folders: [folder('F'), folder('G')] }, { from: 'x', analyses: [analysis], aiAnalyses: [{}] })))
  assert.deepEqual(s, { appVersion: '0.1.0', exportedAt: '2026-10-23T10:00:00.000Z', symbols: 1, analyses: 2, hasKeys: false, from: 'pc' })
  assert.equal(summaryOf(parseBackup(file({}, { from: 'phone' }))).from, 'phone')
})

test('what a foreign file draws with is filtered: broken drawings, unknown ranges, charts without drawings (review 24.12.)', () => {
  const line = { id: 'ok', type: 'trend', p1: { time: 1, price: 1 }, p2: { time: 2, price: 2 } }
  const chart = { id: 'c1', name: 'x', symbol: 'AAPL', timeframe: '1D', drawings: [line, { id: 'b', type: 'trend' }] }
  const state = {
    timeframe: '9y',
    range: 'x',
    tabs: [{ id: 't', symbol: 'AAPL', timeframe: '7x', range: 'evil', chartId: 'c2' }, { id: 'u', symbol: 'AAPL', timeframe: '1h', range: '1J' }],
    drawings: { 't:AAPL': [{ id: 'b', type: 'trend' }, line] },
    charts: [chart, { id: 'c2', name: 'y', symbol: 'AAPL', timeframe: '1D' }]
  }
  const out = parseBackup(backup({ store: { state, version: 8 } })).store!.state
  assert.deepEqual(out.drawings, { 't:AAPL': [line] })
  assert.deepEqual(out.charts, [{ ...chart, drawings: [line] }])
  assert.deepEqual(out.tabs, [{ id: 't', symbol: 'AAPL', timeframe: '1D', range: null, chartId: 'c2' }, { id: 'u', symbol: 'AAPL', timeframe: '1h', range: '1J' }])
  assert.deepEqual([out.timeframe, out.range], ['1D', null])
})

test('symbols named like a built-in object field stay out: names[symbol] would be an object and the window only an error', () => {
  const state = {
    symbol: '__proto__',
    folders: [{ id: 'f', name: 'x', symbols: ['AAPL', '__proto__', 'constructor'], collapsed: false }],
    pinned: ['toString', 'AAPL'],
    tabs: [{ id: 't', symbol: '__proto__', timeframe: '1D' }, { id: 'u', symbol: 'AAPL', timeframe: '1D' }],
    alarms: ['__proto__', 'AAPL'].map((symbol, i) => ({ id: `a${i}`, symbol, op: 'above', price: 1, createdAt: 1 }))
  }
  const out = parseBackup(backup({ store: { state, version: 8 } })).store!.state
  assert.deepEqual((out.folders as { symbols: string[] }[])[0].symbols, ['AAPL'])
  assert.deepEqual(out.pinned, ['AAPL'])
  assert.deepEqual((out.tabs as { id: string }[]).map((x) => x.id), ['u'])
  assert.equal(out.symbol, undefined)
  assert.deepEqual((out.alarms as { id: string }[]).map((x) => x.id), ['a1'])
})

test('a store nested thousands deep is refused (reading its units ran out of stack at every start)', () => {
  let deep: unknown = []
  for (let i = 0; i < 2_000; i++) deep = [deep]
  assert.throws(() => parseBackup(backup({ store: { state: { charts: [{ id: 'c', name: 'x', drawings: [], x: deep }] }, version: 8 } })))
})

test('a store too big for one sync message is refused; big charts do not count (they show and can be deleted)', () => {
  const names = Object.fromEntries(Array.from({ length: 30 }, (_, i) => [`S${i}`, 'x'.repeat(290_000)]))
  assert.throws(() => parseBackup(backup({ store: { state: { names }, version: 8 } })))
  const symbols = Array.from({ length: 5_000 }, (_, i) => `S${i}`)
  const own = { folders: [{ id: 'f', name: 'x', symbols, collapsed: false }], names: Object.fromEntries(symbols.map((s) => [s, 'A company with a rather long name Inc.'])) }
  assert.ok(parseBackup(backup({ store: { state: own, version: 8 } })).store)
})

test('a version 3 store counts its drawings once per tab, as they are laid out at the start', () => {
  const text = 'x'.repeat(200)
  const list = (s: number) => Array.from({ length: 1_000 }, (_, i) => ({ id: `d${s}-${i}`, type: 'text', points: [{ time: 1, price: 2 }], text }))
  const drawings = Object.fromEntries(Array.from({ length: 8 }, (_, s) => [`S${s}`, list(s)]))
  const tab = (id: string) => ({ id, symbol: 'AAPL', timeframe: '1D' })
  const file = (tabs: object[]) => backup({ store: { state: { tabs, drawings }, version: 3 } })
  assert.ok(parseBackup(file([tab('a')])).store)
  assert.throws(() => parseBackup(file([tab('a'), tab('b'), tab('c')])))
  // With the tab's own name, which may be long.
  assert.throws(() => parseBackup(file([tab('a'.repeat(190))])))
})

test('a tab without a candle size gets one', () => {
  const state = { tabs: [{ id: 't', symbol: 'AAPL' }] }
  assert.deepEqual(parseBackup(backup({ store: { state, version: 8 } })).store!.state.tabs, [{ id: 't', symbol: 'AAPL', timeframe: '1D' }])
})

test('thousands of line alarms are refused: each needs its own price table, and past what is kept every quote would build them all again', () => {
  const file = (n: number) => {
    const alarms = Array.from({ length: n }, (_, i) => ({ id: `a${i}`, symbol: 'AAPL', op: 'above', price: 1, createdAt: i + 1, line: { key: 't:AAPL', drawing: 'd', part: 'main' } }))
    return backup({ store: { state: { alarms }, version: 8 } })
  }
  assert.ok(parseBackup(file(1_000)).store)
  assert.throws(() => parseBackup(file(1_001)))
})

// ── Security audit 25.12.: a foreign file must not stop the phone sync later on ──

test('what no sync key allows is left out one by one: drawing ids, tab, chart and open symbols', () => {
  const line = (id: string) => ({ id, type: 'hline', price: 1 })
  const chart = (id: string, symbol: string, ...ids: string[]) => ({ id, name: id, symbol, timeframe: '1D', drawings: ids.map(line) })
  const state = {
    symbol: 'A:B',
    tabs: [{ id: 't', symbol: 'A B', timeframe: '1D' }, { id: 'u', symbol: 'AAPL', timeframe: '1D' }],
    drawings: { 'u:AAPL': [line('d 1'), line('a:b'), line('ok')] },
    charts: [chart('c 1', 'AAPL'), chart('c2', 'A B'), chart('c3', 'AAPL', 'a b', 'ok')]
  }
  const b = parseBackup(backup({ store: { state, version: 8 } }))
  const out = b.store!.state as { symbol?: string; tabs: { id: string }[]; drawings: Record<string, { id: string }[]>; charts: { id: string; drawings: { id: string }[] }[] }
  assert.equal(out.symbol, undefined)
  assert.deepEqual(out.tabs.map((x) => x.id), ['u'])
  assert.deepEqual(out.drawings['u:AAPL'].map((d) => d.id), ['ok'])
  assert.deepEqual(out.charts.map((c) => [c.id, c.drawings.map((d) => d.id)]), [['c3', ['ok']]])
  assert.equal(summaryOf(b).cut, undefined)
})

test('a folder named like an order list gets an id of its own; all folders stay', () => {
  const state = { folders: ['folders', 'mine', 'tabs', 'pins'].map(folder) }
  const out = parseBackup(backup({ store: { state, version: 8 } })).store!.state.folders as { id: string; name: string }[]
  assert.deepEqual(out.map((f) => f.name), ['folders', 'mine', 'tabs', 'pins'])
  assert.deepEqual(out.filter((f) => ['folders', 'mine', 'tabs', 'pins'].includes(f.id)).map((f) => f.id), ['mine'])
})

test('a big saved chart comes in as several, whole; too many drawings on one open chart are cut and counted', () => {
  const drawings = Array.from({ length: 10_000 }, (_, i) => ({ id: `d${i}`, type: 'hline', price: i + 1 }))
  const state = { charts: [{ id: 'c', name: 'Big', symbol: 'AAPL', timeframe: '1D', drawings }], drawings: { 't:AAPL': drawings } }
  const b = parseBackup(backup({ store: { state, version: 8 } }))
  const out = b.store!.state as { charts: { id: string; name: string; drawings: unknown[] }[]; drawings: Record<string, unknown[]> }
  assert.deepEqual(out.charts.flatMap((c) => c.drawings), drawings)
  assert.deepEqual(out.charts.slice(0, 2).map((c) => [c.id, c.name]), [['c', 'Big'], ['c-p2', 'Big (2)']])
  assert.ok(out.charts.every((c) => JSON.stringify(c).length < 300_000))
  assert.equal(out.drawings['t:AAPL'].length, 1000)
  assert.equal(summaryOf(b).cut, 9000)
})

test('fetched exchange rates stay out of an import, those set by hand come along; thousands of alarms are refused', () => {
  const rate = { rate: 9, at: 9e15, source: 'Yahoo' }
  assert.deepEqual(parseBackup(backup({ store: { state: { fxRates: { 'EUR/USD': rate }, fxManual: { 'EUR/USD': 1.1 } }, version: 8 } })).store!.state, { fxManual: { 'EUR/USD': 1.1 } })
  const alarms = (n: number) => backup({ store: { state: { alarms: Array.from({ length: n }, (_, i) => ({ id: `a${i}`, symbol: 'AAPL', op: 'above', price: 1, createdAt: 1 })) }, version: 8 } })
  assert.ok(parseBackup(alarms(2000)).store)
  assert.throws(() => parseBackup(alarms(2001)))
})
