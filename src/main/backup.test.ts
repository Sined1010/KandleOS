// The import and the settling as the app runs them (backup.ts, analysis.ts), on real files; only electron is a stand-in.
import { registerHooks } from 'node:module'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const dir = await mkdtemp(join(tmpdir(), 'kandleos-app-'))
const picked = join(dir, 'picked.json')
const saved = join(dir, 'saved.json')
const g = globalThis as unknown as { told: number }
g.told = 0
const ELECTRON = `
export const app = { getPath: () => ${JSON.stringify(dir)}, on: () => {}, getVersion: () => '1', isPackaged: false, getAppPath: () => ${JSON.stringify(dir)} }
export const safeStorage = { isEncryptionAvailable: () => false }
export const BrowserWindow = { getAllWindows: () => [{ webContents: { send: () => globalThis.told++ } }], fromWebContents: () => null }
export const dialog = { showSaveDialog: async () => ({ canceled: false, filePath: ${JSON.stringify(saved)} }), showOpenDialog: async () => ({ canceled: false, filePaths: [${JSON.stringify(picked)}] }) }
export const ipcMain = { handle: () => {}, on: () => {} }
export const net = {}, session = {}, shell = {}, utilityProcess = {}`
// The imports of main leave out ".ts", which only the bundler resolves.
registerHooks({
  resolve: (name, context, next) =>
    name === 'electron' ? { url: `data:text/javascript,${encodeURIComponent(ELECTRON)}`, shortCircuit: true } : next(/^\.\.?\//.test(name) && !/\.\w+$/.test(name) ? `${name}.ts` : name, context)
})
const { setHttp } = await import('../data/http.ts')
const { applyBackup, exportBackup, pickBackup } = await import('./backup.ts')
const { analysisRoot, book, purges, settleView } = await import('./analysis.ts')

const PHONE = 'a'.repeat(36)
const sec = (iso: string) => Date.parse(iso) / 1000
const decided = Date.parse('2026-10-01T12:00:00Z')
const run = {
  format: 1, method: 'technical', id: `2026-10-01_${decided}`, symbols: ['BTCUSDT'], report: 'r', check: { untagged: 0, mismatched: 0 },
  sheet: { method: 'technical', symbols: ['BTCUSDT'], lang: 'de', notes: [], facts: [], gaps: [] }, asOf: decided / 1000, createdAt: decided, model: 'm', provider: 'anthropic'
}
const entry = {
  id: run.id, book: 'live', symbol: 'BTCUSDT', asOf: decided / 1000, decidedAt: decided, baseTime: sec('2026-09-30T00:00:00Z'), timeZone: 'UTC', rating: 'Buy', draft: null, horizon: 'MEDIUM', reason: 'x',
  provider: 'anthropic', model: 'm', source: 'Binance', bench: null, benchSource: null, basis: { methods: ['technical'], parts: ['a'], version: 2 }, appVersion: '1.2.0'
}
const report = {
  id: '2026-10-23_1761220000000', symbol: 'AAPL', ticker: 'AAPL', date: '2026-10-23', createdAt: 1761220000000, durationSec: 300, provider: 'anthropic', deepModel: 'a', quickModel: 'b',
  analysts: ['market'], rating: 'Hold', reports: { decision: 'x' }, stats: { calls: 1, tokensIn: 2, tokensOut: 3 }
}
const FILE = {
  app: 'KandleOS', format: 1, appVersion: '1.2.0', exportedAt: '', store: { state: { folders: [] }, version: 8 }, analyses: [report, { ...report, id: '2026-10-24_1761220000001' }], keys: null,
  archive: { archive: '', summary: {} }, practice: '', aiAnalyses: [run], decisions: { live: JSON.stringify({ entry }) + '\n' }
}
const apply = async (writeStore: () => Promise<void> = async () => {}) => {
  await pickBackup(null as never)
  return applyBackup('', writeStore)
}
/** A folder where the app writes this file first: the writing fails. */
const block = async (...path: string[]) => {
  const at = join(dir, ...path) + '.tmp'
  await mkdir(at, { recursive: true })
  return () => rm(at, { recursive: true })
}

test('an import on the PC goes on over a part that cannot be written, names just those, and the file taken again brings them', async (t) => {
  t.mock.method(console, 'error', () => {})
  await writeFile(picked, JSON.stringify(FILE))
  // The store first: without it nothing else is touched, and no path is shown.
  const before = await readdir(dir)
  await assert.rejects(apply(() => Promise.reject(new Error(`ENOSPC: write '${dir}'`))), (e: Error) => /^Nothing was imported/.test(e.message) && !e.message.includes(dir))
  assert.deepEqual(await readdir(dir), before)

  const free = [await block('practice', 'practice.jsonl'), await block('agents', 'results', 'AAPL', report.id + '.json')]
  assert.deepEqual(await apply(), { runs: 0, entries: 0, failed: ['TradingAgents reports', 'Practice account'] })
  assert.deepEqual((await readdir(join(dir, 'agents', 'results', 'AAPL'))).filter((f) => f.endsWith('.json')), ['2026-10-24_1761220000001.json'])
  assert.deepEqual([(await readdir(join(analysisRoot(), 'BTCUSDT'))).length, (await book('live').read()).entries.length], [1, 1])
  for (const f of free) await f()

  // The wish to delete cannot be taken back: neither runs nor book, the rest all the same.
  await rm(join(analysisRoot(), 'BTCUSDT'), { recursive: true })
  await purges().add(PHONE)
  const unlock = await block('link-purge.json')
  assert.deepEqual(await apply(), { runs: 0, entries: 0, failed: ['AI analyses, Decision book'] })
  await unlock()
  assert.deepEqual([await purges().list(), (await readdir(analysisRoot())).includes('BTCUSDT')], [[PHONE], false])
  assert.equal((await readdir(join(dir, 'agents', 'results', 'AAPL'))).length, 2)

  // A book that fails after the wish was taken back: both are said.
  await mkdir(join(dir, 'decisions', 'test', 'book.jsonl'), { recursive: true })
  await writeFile(picked, JSON.stringify({ ...FILE, decisions: { ...FILE.decisions, test: JSON.stringify({ entry: { ...entry, book: 'test' } }) } }))
  assert.deepEqual(await apply(), { runs: 0, entries: 0, book: true, unpurged: true, failed: ['Decision book'] })
  await rm(join(dir, 'decisions', 'test', 'book.jsonl'), { recursive: true })
  for (let n = 0; n < 2; n++) {
    assert.deepEqual(await apply(), { runs: 0, entries: 0, failed: [] })
    assert.deepEqual([(await book('live').read()).entries.length, (await book('test').read()).entries.length], [1, 1])
  }
  assert.equal((await readFile(join(dir, 'decisions', 'live', 'book.jsonl'), 'utf8')).trim().split('\n').length, 1)
})

test('a PC backup names the TradingAgents reports and analyses it could not read, and nothing when all are there', async () => {
  await writeFile(picked, JSON.stringify(FILE))
  await apply()
  const results = join(dir, 'agents', 'results')
  const made = async () => {
    const { notes } = (await exportBackup(null as never, JSON.stringify(FILE.store), {}))!
    const file = JSON.parse(await readFile(saved, 'utf8'))
    return { notes, reports: file.analyses.length, runs: file.aiAnalyses.length }
  }
  // Neither a report by its name nor a folder of them.
  await writeFile(join(results, 'AAPL', 'notes.json'), '{half')
  await writeFile(join(results, 'stray.txt'), '')
  assert.deepEqual(await made(), { notes: [], reports: 2, runs: 1 })
  await writeFile(join(results, 'AAPL', '2026-10-25_3.json'), '{half')
  assert.deepEqual(await made(), { notes: ['1 TradingAgents report could not be read and is missing from the file.'], reports: 2, runs: 1 })
  // Stands for files another program holds.
  await mkdir(join(results, 'AAPL', '2026-10-26_4.json'))
  await mkdir(join(analysisRoot(), 'BTCUSDT', '2026-10-27_5.json'))
  assert.deepEqual(await made(), { notes: ['1 analysis could not be read and is missing from the file.', '2 TradingAgents reports could not be read and are missing from the file.'], reports: 2, runs: 1 })
  await rm(join(analysisRoot(), 'BTCUSDT', '2026-10-27_5.json'), { recursive: true })
  await rm(results, { recursive: true })
  assert.deepEqual((await made()).notes, [])
  await writeFile(results, '')
  assert.match((await made()).notes.join(), /^The storage of the TradingAgents reports/)
  await rm(results)
})

test('settling, also asked for by a phone: the windows hear of new results only, one runs at a time, and what came in meanwhile gets its result too', async () => {
  const late = { ...entry, id: `2026-10-02_${decided + 86_400_000}`, symbol: 'ETHUSDT', asOf: entry.asOf + 86400, decidedAt: decided + 86_400_000, baseTime: entry.baseTime + 86400 }
  const asked: string[] = []
  let now = 0
  let most = 0
  setHttp(async (url) => {
    asked.push(new URL(url).searchParams.get('symbol')!)
    most = Math.max(most, ++now)
    await new Promise((ok) => setTimeout(ok, 10))
    // Comes in while the first settling loads its prices.
    if (asked.length === 1) await book('live').add(late)
    now--
    const days = Array.from({ length: 40 }, (_, i) => [Date.parse('2026-09-25T00:00:00Z') + i * 86_400_000, 100 + i, 100 + i, 100 + i, 100 + i, 1])
    return { status: 200, ok: true, json: async () => days, text: async () => '', setCookies: [] }
  })
  g.told = 0
  const first = settleView('live')
  await new Promise((ok) => setTimeout(ok, 1))
  const rest = [settleView('live'), settleView('live')]
  assert.deepEqual((await first).settled.map((s) => s.id), [entry.id, entry.id])
  for (const b of await Promise.all(rest)) assert.equal(b.settled.length, 4)
  assert.deepEqual([asked, most], [['BTCUSDT', 'ETHUSDT'], 1])
  // The second notice waits its two seconds (tellWindows).
  await new Promise((ok) => setTimeout(ok, 2100))
  assert.equal(g.told, 2)
  // Nothing new: nobody is told, so a reload can never set off the next.
  await settleView('live')
  await new Promise((ok) => setTimeout(ok, 2100))
  assert.equal(g.told, 2)
})
