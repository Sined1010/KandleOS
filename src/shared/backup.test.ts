import test from 'node:test'
import assert from 'node:assert/strict'
import { backupName, importedStore, parseBackup, phoneBackup, summaryOf } from './backup.ts'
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
    { state: { drawings: { 'zz:A B': [{ id: 'd', type: 'hline' }] } }, version: 8 },
    // A drawing on a tab that does not exist is hidden, so it could never be deleted by hand: too big a one is refused.
    { state: { drawings: { 'zz:AAPL': [{ id: 'd', type: 'hline', price: 1, junk: 'x'.repeat(300_001) }] } }, version: 8 },
    { state: { alarms: [{ ...alarm('a1'), junk: 'x'.repeat(300_001) }] }, version: 8 },
    { state: { drawings: { 't:AAPL': [{ id: 'd 1', type: 'hline' }] } }, version: 8 },
    { state: { charts: [{ id: 'c 1', name: 'x', drawings: [] }] }, version: 8 },
    { state: { alarms: [alarm('a 1')] }, version: 8 },
    { state: { drawings: { 'A B': [{ id: 'd', type: 'hline' }] } }, version: 3 },
    // v1 kept a flat watchlist; migrate turns it into folders after this check.
    { state: { watchlist: ['A B'] }, version: 1 }
  ])
    assert.throws(() => parseBackup(backup({ store })), JSON.stringify(store).slice(0, 80))
  const ok = {
    drawings: { 't:AAPL': [{ id: 'd', type: 'trend', p1: { time: 1, price: 1 }, p2: { time: 2, price: 2 } }] },
    // A big chart still comes in: it shows in the chart list and can be deleted there.
    charts: [{ id: 'c1', name: 'x', drawings: Array(20_000).fill({ id: 'd', type: 'hline', price: 1 }) }],
    alarms: [alarm('a1')]
  }
  assert.ok(parseBackup(backup({ store: { state: ok, version: 8 } })).store)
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

test('a phone file carries nothing that could replace PC-only data', () => {
  const store = JSON.stringify({ state: { folders: [], sync: { stamps: {}, seen: {}, bases: { pc: [] } } }, version: 8 })
  const text = phoneBackup(store, '1.2.0', new Date('2026-12-22T10:00:00Z'))
  const v = JSON.parse(text)
  for (const k of ['archive', 'practice', 'aiAnalyses', 'decisions']) assert.ok(!(k in v), k)
  assert.equal(v.keys, null)
  assert.deepEqual(v.analyses, [])
  assert.ok(!('sync' in v.store.state))
  const b = parseBackup(text)
  assert.deepEqual([b.from, b.archive, b.practice, b.appVersion], ['phone', undefined, undefined, '1.2.0'])
  assert.equal(backupName(b.exportedAt), 'KandleOS-Sicherung-2026-12-22.json')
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

test('a phone file never brings what only the PC keeps, even if someone wrote it in', () => {
  const b64 = 'AAAA'
  const b = parseBackup(
    JSON.stringify({
      app: 'KandleOS', format: 1, from: 'phone', appVersion: '1.2.0', exportedAt: '', store: { state: { folders: [] }, version: 8 }, analyses: [],
      keys: { kdf: 'scrypt', n: 2 ** 15, r: 8, p: 1, salt: b64, iv: b64, tag: b64, data: b64 },
      archive: { archive: '', summary: {} }, practice: '', aiAnalyses: [], decisions: { live: '' }
    })
  )
  assert.deepEqual(b, { app: 'KandleOS', format: 1, from: 'phone', appVersion: '1.2.0', exportedAt: '', store: { state: { folders: [] }, version: 8 }, analyses: [], keys: null })
})
