import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { listRuns, phoneRuns, runDir, saveRunIfNew, storedRuns } from './analysisFiles.ts'
import type { NewAnalysis } from './analysisRun.ts'

const FOLDER = '12345678-1234-1234-1234-123456789abc'
const run = (id: string, over: Record<string, unknown> = {}): NewAnalysis =>
  ({ format: 1, method: 'technical', id, symbols: ['AAPL'], report: 'r', check: { untagged: 0, mismatched: 0 }, sheet: { method: 'technical', lang: 'de', notes: [], facts: [], gaps: [] }, asOf: 1, createdAt: 1, model: 'm', provider: 'anthropic', ...over }) as unknown as NewAnalysis

const allRuns = async (root: string): Promise<NewAnalysis[]> => (await Promise.all((await storedRuns(root)).map((r) => r.text()))).flatMap((x) => (x === null ? [] : [JSON.parse(x)]))

test('runDir: a folder run lives in _folder-<id>, others under the first symbol', () => {
  assert.equal(runDir('r', run('2026-01-01_1')), join('r', 'AAPL'))
  assert.equal(runDir('r', run('2026-01-01_1', { folderId: FOLDER })), join('r', `_folder-${FOLDER}`))
})

test('storedRuns has symbol and folder runs, own ones first, then the newest; no tool-models.json, no broken or deleted file', async () => {
  const root = await mkdtemp(join(tmpdir(), 'kandleos-runs-'))
  const a = run('2026-01-01_1')
  const b = run('2026-01-02_2', { folderId: FOLDER })
  const p = run('2026-01-09_9', { from: 'phone', gotAt: 5 })
  assert.ok(await saveRunIfNew(root, p))
  assert.ok(await saveRunIfNew(root, a))
  assert.ok(await saveRunIfNew(root, b))
  await writeFile(join(root, 'tool-models.json'), JSON.stringify(run('2026-01-03_3')))
  await writeFile(join(root, 'AAPL', '2026-01-04_4.json'), '{broken')
  assert.deepEqual(await allRuns(root), [b, a, p])
  assert.deepEqual((await storedRuns(root)).map((r) => r.size), [b, a, p].map((x) => Buffer.byteLength(JSON.stringify(x))))
  assert.deepEqual((await listRuns(join(root, 'AAPL'))).map((x) => x.id), [p.id, a.id])
  // Broken since the last count: the index still has it.
  await writeFile(join(root, 'AAPL', `${p.id}.json`), '{broken')
  assert.deepEqual(await allRuns(root), [b, a])
  assert.deepEqual(await allRuns(join(root, 'nope')), [])
})

test('listRuns stops at the number of bytes a phone may get: the newest first, always one', async () => {
  const root = await mkdtemp(join(tmpdir(), 'kandleos-runs-'))
  for (const n of [1, 2, 3, 4]) await saveRunIfNew(root, run(`2026-01-0${n}_${n}`, { report: 'ä'.repeat(n === 1 ? 10 : 5000) }))
  const ids = async (bytes?: number) => (await listRuns(join(root, 'AAPL'), 20, bytes)).map((a) => a.id.slice(-1)).join('')
  assert.equal(await ids(), '4321')
  // The small oldest one would fit, but a phone must be able to tell what is missing: only older ones.
  assert.equal(await ids(25_000), '43')
  assert.equal(await ids(10), '4')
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

test('phoneRuns counts the runs of phones and their bytes: after a deletion, without its index, with a broken one', async () => {
  const root = await mkdtemp(join(tmpdir(), 'kandleos-runs-'))
  const index = join(root, 'phone-runs.json')
  const phone = [run('2026-01-01_1', { from: 'phone', gotAt: 5, report: 'ä' }), run('2026-01-02_2', { from: 'phone', gotAt: 5, folderId: FOLDER }), run('2026-01-03_3', { from: 'phone', gotAt: 5 })]
  const bytes = (rs: NewAnalysis[]) => ({ n: rs.length, bytes: rs.reduce((n, a) => n + Buffer.byteLength(JSON.stringify(a)), 0) })
  assert.deepEqual(await phoneRuns(join(root, 'nope')), bytes([]))
  for (const a of [...phone.slice(0, 2), run('2026-01-04_4')]) await saveRunIfNew(root, a)
  assert.deepEqual(await phoneRuns(root), bytes(phone.slice(0, 2)))
  // Saved since then, without anyone telling the index.
  await saveRunIfNew(root, phone[2])
  assert.deepEqual(await phoneRuns(root), bytes(phone))
  await rm(join(root, 'AAPL', phone[0].id + '.json'))
  assert.deepEqual(await phoneRuns(root), bytes(phone.slice(1)))
  for (const broken of ['', '{"AAPL/', 'null', '[1]', JSON.stringify({ ['AAPL/' + phone[2].id + '.json']: 'x' })]) {
    await writeFile(index, broken)
    assert.deepEqual(await phoneRuns(root), bytes(phone.slice(1)), broken)
  }
  await rm(index)
  assert.deepEqual(await phoneRuns(root), bytes(phone.slice(1)))
})

test('phoneRuns reads a run once, not at every transfer', async () => {
  const root = await mkdtemp(join(tmpdir(), 'kandleos-runs-'))
  const [a, own] = [run('2026-01-01_1', { from: 'phone', gotAt: 5 }), run('2026-01-02_2')]
  for (const r of [a, own]) await saveRunIfNew(root, r)
  const before = await phoneRuns(root)
  // Read again, these would count differently.
  await writeFile(join(root, 'AAPL', a.id + '.json'), '{}')
  await writeFile(join(root, 'AAPL', own.id + '.json'), JSON.stringify({ from: 'phone', gotAt: 5 }))
  assert.deepEqual(await phoneRuns(root), before)
})
