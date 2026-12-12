import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { allRuns, listRuns, runDir, saveRunIfNew } from './analysisFiles.ts'
import type { NewAnalysis } from './analysisRun.ts'

const FOLDER = '12345678-1234-1234-1234-123456789abc'
const run = (id: string, over: Record<string, unknown> = {}): NewAnalysis =>
  ({ format: 1, method: 'technical', id, symbols: ['AAPL'], report: 'r', check: { untagged: 0, mismatched: 0 }, sheet: { method: 'technical', lang: 'de', notes: [], facts: [], gaps: [] }, asOf: 1, createdAt: 1, model: 'm', provider: 'anthropic', ...over }) as unknown as NewAnalysis

test('runDir: a folder run lives in _folder-<id>, others under the first symbol', () => {
  assert.equal(runDir('r', run('2026-01-01_1')), join('r', 'AAPL'))
  assert.equal(runDir('r', run('2026-01-01_1', { folderId: FOLDER })), join('r', `_folder-${FOLDER}`))
})

test('allRuns reads symbol and folder runs, skips tool-models.json and broken files', async () => {
  const root = await mkdtemp(join(tmpdir(), 'kandleos-runs-'))
  const a = run('2026-01-01_1')
  const b = run('2026-01-02_2', { folderId: FOLDER })
  assert.ok(await saveRunIfNew(root, a))
  assert.ok(await saveRunIfNew(root, b))
  await writeFile(join(root, 'tool-models.json'), JSON.stringify(run('2026-01-03_3')))
  await writeFile(join(root, 'AAPL', '2026-01-04_4.json'), '{broken')
  const all = await allRuns(root)
  assert.deepEqual(all.map((x) => x.id).sort(), [a.id, b.id])
  assert.deepEqual((await listRuns(join(root, 'AAPL'))).map((x) => x.id), [a.id])
  assert.deepEqual(await allRuns(join(root, 'nope')), [])
})

test('saveRunIfNew never overwrites', async () => {
  const root = await mkdtemp(join(tmpdir(), 'kandleos-runs-'))
  const a = run('2026-01-01_1')
  assert.equal(await saveRunIfNew(root, a), true)
  assert.equal(await saveRunIfNew(root, { ...a, report: 'other' }), false)
  assert.equal(JSON.parse(await readFile(join(root, 'AAPL', `${a.id}.json`), 'utf8')).report, 'r')
})

test('saveRunIfNew refuses what checkSaved refuses', async () => {
  const root = await mkdtemp(join(tmpdir(), 'kandleos-runs-'))
  await mkdir(root, { recursive: true })
  assert.equal(await saveRunIfNew(root, run('../evil')), false)
  assert.equal(await saveRunIfNew(root, { ...run('2026-01-01_1'), report: 5 } as unknown as NewAnalysis), false)
  assert.equal((await allRuns(root)).length, 0)
})

test('saveRunIfNew refuses runs the panel would crash on, takes a complete one', async () => {
  const root = await mkdtemp(join(tmpdir(), 'kandleos-runs-'))
  const noGaps = run('2026-01-01_1', { sheet: { method: 'technical', lang: 'de', notes: [], facts: [] } })
  assert.equal(await saveRunIfNew(root, noGaps), false)
  assert.equal(await saveRunIfNew(root, run('2026-01-01_2', { followUp: {} })), false)
  assert.equal(await saveRunIfNew(root, run('2026-01-01_3', { followUp: { added: 1, calls: [{ name: 'peer' }] } })), false)
  assert.equal(await saveRunIfNew(root, run('2026-01-01_4', { counter: { untagged: 0 } })), false)
  assert.equal(await saveRunIfNew(root, run('2026-01-01_5', { provider: 'nope' })), false)
  const badFact = { id: 1, label: {}, value: 1, unit: '%', text: '1 %', source: 's', date: 'd' }
  assert.equal(await saveRunIfNew(root, run('2026-01-01_7', { sheet: { method: 'technical', lang: 'de', notes: [], facts: [badFact], gaps: [] } })), false)
  assert.equal((await allRuns(root)).length, 0)
  const full = run('2026-01-01_6', {
    followUp: { added: 1, calls: [{ name: 'peer', args: 'MSFT', outcome: 'added', ids: [1] }], tokens: { in: 1, out: 1 } },
    counter: { untagged: 0, mismatched: 0 },
    sheet: { method: 'technical', lang: 'de', notes: [], facts: [], gaps: [{ what: 'w', reason: 'r' }] }
  })
  assert.equal(await saveRunIfNew(root, full), true)
})
