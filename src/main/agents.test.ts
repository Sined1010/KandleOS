// A paid TradingAgents run whose file cannot be written; electron is a stand-in.
import { registerHooks } from 'node:module'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const dir = await mkdtemp(join(tmpdir(), 'kandleos-agents-'))
const ELECTRON = `
export const app = { getPath: () => ${JSON.stringify(dir)}, on: () => {}, getVersion: () => '1.2.0', isPackaged: false, getAppPath: () => ${JSON.stringify(dir)} }
export const safeStorage = { isEncryptionAvailable: () => false }`
registerHooks({
  resolve: (name, context, next) =>
    name === 'electron' ? { url: `data:text/javascript,${encodeURIComponent(ELECTRON)}`, shortCircuit: true } : next(/^\.\.?\//.test(name) && !/\.\w+$/.test(name) ? `${name}.ts` : name, context)
})
const { allAnalyses, keepAnalysis, listAnalyses } = await import('./agents.ts')

test('a report that cannot be saved is listed and in the backup, says so, and is saved once the folder can be written', async () => {
  try {
    const a = {
      id: '2026-12-24_1', symbol: 'AAPL', ticker: 'AAPL', date: '2026-12-24', createdAt: 1, durationSec: 1, provider: 'openai', deepModel: 'm', quickModel: 'm',
      analysts: ['market'], rating: 'Buy', reports: { decision: 'The paid report.' }, stats: {}
    } as unknown as Parameters<typeof keepAnalysis>[0]
    // A file where the folder of all results goes.
    const blocked = join(dir, 'agents', 'results')
    await mkdir(join(dir, 'agents'), { recursive: true })
    await writeFile(blocked, '')

    const shown = await keepAnalysis(a)
    const [kept, ...more] = await listAnalyses('AAPL')
    assert.deepEqual([kept, more.length], [shown, 0])
    assert.match(kept.reports.decision, /(noch nicht gespeichert|not saved yet)[^]*The paid report\./)
    assert.deepEqual(await listAnalyses('MSFT'), [])
    // The backup takes the report itself, without the note.
    assert.deepEqual((await allAnalyses()).analyses, [a])

    await rm(blocked)
    assert.deepEqual(await listAnalyses('AAPL'), [a])
    assert.deepEqual((await allAnalyses()).analyses, [a])
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('a report from a file never replaces one that is here, and none dated in the future comes in', async () => {
  const { importAnalysis } = await import('./agents.ts')
  const now = Date.UTC(2026, 11, 20)
  const a = {
    id: '2026-12-01_7', symbol: 'IMPT', ticker: 'IMPT', date: '2026-12-01', createdAt: now - 1, durationSec: 1, provider: 'openai', deepModel: 'm', quickModel: 'm',
    analysts: ['market'], rating: 'Buy', reports: { decision: 'x' }, stats: {}
  }
  assert.equal(await importAnalysis(a as never, now), true)
  assert.equal(await importAnalysis({ ...a, rating: 'Sell' } as never, now), true)
  assert.equal(await importAnalysis({ ...a, id: '9999-12-31_8' } as never, now), false)
  assert.equal(await importAnalysis({ ...a, id: '2026-12-02_9', createdAt: now * 2 } as never, now), false)
  assert.deepEqual((await listAnalyses('IMPT')).map((x) => [x.id, x.rating]), [['2026-12-01_7', 'Buy']])
  await rm(dir, { recursive: true, force: true })
})

test('the list for a phone stops at its size limit, but always has the newest', async () => {
  const { saveAnalysis } = await import('./agents.ts')
  const of = (n: number) => ({
    id: `2026-12-0${n}_${n}`, symbol: 'BIGG', ticker: 'BIGG', date: '2026-12-01', createdAt: n, durationSec: 1, provider: 'openai', deepModel: 'm', quickModel: 'm',
    analysts: ['market'], rating: 'Buy', reports: { decision: 'x'.repeat(1000) }, stats: {}
  })
  for (const n of [1, 2, 3]) await saveAnalysis(of(n) as never)
  assert.deepEqual((await listAnalyses('BIGG', 2600)).map((a) => a.id), [of(3).id, of(2).id])
  assert.deepEqual((await listAnalyses('BIGG', 10)).map((a) => a.id), [of(3).id])
  assert.equal((await listAnalyses('BIGG')).length, 3)
  await rm(dir, { recursive: true, force: true })
})
