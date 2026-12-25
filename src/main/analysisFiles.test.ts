import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { listRuns, phoneRuns, removeRun, runDir, runsOf, saveRunIfNew, storedRuns } from './analysisFiles.ts'
import { pcBackup, type Backup } from '../shared/backup.ts'
import { headlineOf, holdShown, shownFor } from '../shared/analysis/simple.ts'
import type { NewAnalysis } from './analysisRun.ts'

const FOLDER = '12345678-1234-1234-1234-123456789abc'
const run = (id: string, over: Record<string, unknown> = {}): NewAnalysis =>
  ({ format: 1, method: 'technical', id, symbols: ['AAPL'], report: 'r', check: { untagged: 0, mismatched: 0 }, sheet: { method: 'technical', lang: 'de', notes: [], facts: [], gaps: [] }, asOf: 1, createdAt: 1, model: 'm', provider: 'anthropic', ...over }) as unknown as NewAnalysis

const allRuns = async (root: string): Promise<NewAnalysis[]> => (await Promise.all((await storedRuns(root)).runs.map((r) => r.text()))).flatMap((x) => (x === null ? [] : [JSON.parse(x)]))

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
  assert.deepEqual((await storedRuns(root)).runs.map((r) => r.size).filter((n) => n), [b, a, p].map((x) => Buffer.byteLength(JSON.stringify(x))))
  assert.deepEqual((await listRuns(join(root, 'AAPL'))).map((x) => x.id), [p.id, a.id])
  // Broken since the last count: the index still has it.
  await writeFile(join(root, 'AAPL', `${p.id}.json`), '{broken')
  assert.deepEqual(await allRuns(root), [b, a])
  assert.deepEqual(await allRuns(join(root, 'nope')), [])
})

test('a PC backup counts the runs it cannot read: a held file, half a run, one of a newer app; without any it says nothing', async () => {
  const root = await mkdtemp(join(tmpdir(), 'kandleos-runs-'))
  const [a, b] = [run('2026-01-01_1'), run('2026-01-02_2')]
  for (const r of [a, b]) await saveRunIfNew(root, r)
  const file = (id: string) => join(root, 'AAPL', id + '.json')
  const made = async () => {
    const { runs, whole } = await storedRuns(root)
    const { text, unread, left } = await pcBackup({ app: 'KandleOS', format: 1, appVersion: '1', exportedAt: '', store: null, analyses: [], keys: null } as unknown as Backup, runs)
    return { ids: JSON.parse(text).aiAnalyses.map((r: NewAnalysis) => r.id), unread, left, whole }
  }
  const fine = { ids: [b.id, a.id], unread: 0, left: 0, whole: true }
  assert.deepEqual(await made(), fine)
  // No run by its name.
  await writeFile(join(root, 'AAPL', 'notes.json'), '{broken')
  assert.deepEqual(await made(), fine)
  // Stands for a file another program holds: reading it fails, though it is there.
  await mkdir(file('2026-01-03_3'))
  assert.deepEqual(await made(), { ...fine, unread: 1 })
  // Deleting what a phone sent stops only for a file it cannot read, not for one that holds no run.
  await writeFile(file('2026-01-04_4'), '{"format":1,"id"')
  await writeFile(file('2026-01-05_5'), JSON.stringify({ ...a, method: 'not known yet' }))
  assert.deepEqual([await made(), (await runsOf(root, 'x')).unread], [{ ...fine, unread: 3 }, 1])
  // Read once and held since: the index still has it.
  await rm(file(a.id))
  await mkdir(file(a.id))
  assert.deepEqual(await made(), { ...fine, ids: [b.id], unread: 4 })
  // A folder that cannot be read: nobody knows how many.
  await writeFile(join(root, 'not-a-folder'), '')
  assert.equal((await storedRuns(root)).whole, true)
  assert.equal((await storedRuns(join(root, 'not-a-folder'))).whole, false)
})

test('the run being read stays when a phone hands over 20 newer ones, and goes once it is deleted', async () => {
  const root = await mkdtemp(join(tmpdir(), 'kandleos-runs-'))
  const dir = join(root, 'AAPL')
  const rated = (id: string, gotAt: number) => run(id, { method: 'rating', ratingVersion: 2, rating: { final: 'Buy', draft: null, horizon: null, reason: null, risk: null }, createdAt: Number(id.split('_')[1]), from: 'phone', gotAt })
  const [read, picked] = [rated('2026-01-01_2', 5), run('2026-01-01_1')]
  for (const a of [picked, read]) await saveRunIfNew(root, a)
  const since = 10
  const shown = (l: NewAnalysis[]) => shownFor('AAPL', null, holdShown(l, since)).shown?.id
  assert.equal(shown(await listRuns(dir)), read.id)
  for (let n = 10; n < 30; n++) await saveRunIfNew(root, rated(`2026-01-02_${n}`, 20))
  const keep = [read.id, picked.id]
  const list = await listRuns(dir, 20, Infinity, keep)
  assert.deepEqual([list.length, list.slice(-2).map((a) => a.id), shown(list)], [22, keep, read.id])
  // Not twice when it is among the newest.
  assert.equal((await listRuns(dir, 20, Infinity, ['2026-01-02_29'])).length, 20)
  // Its phone was removed: gone, and never the newest in its place by force.
  await removeRun(join(dir, read.id + '.json'))
  const after = await listRuns(dir, 20, Infinity, keep)
  assert.deepEqual([after.some((a) => a.id === read.id), after.at(-1)?.id], [false, picked.id])
  assert.ok(headlineOf(after[0]))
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

test('a run taken from a file takes no place of the phones, but still goes behind the own ones in a full backup', async () => {
  const root = await mkdtemp(join(tmpdir(), 'kandleos-runs-'))
  const [own, file] = [run('2026-01-01_1'), run('2026-01-02_2', { from: 'phone', gotAt: 5, device: 'file' })]
  for (const r of [own, file]) await saveRunIfNew(root, r)
  // The second time from the index.
  for (let i = 0; i < 2; i++) {
    assert.deepEqual(await phoneRuns(root), { n: 0, bytes: 0 })
    assert.deepEqual((await allRuns(root)).map((r) => r.id), [own.id, file.id])
  }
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

test('phoneRuns counts one phone alone, also from the index and from an index of before', async () => {
  const root = await mkdtemp(join(tmpdir(), 'kandleos-runs-'))
  const [A, B] = ['a'.repeat(36), 'b'.repeat(36)]
  for (const [i, device] of [A, A, B].entries()) await saveRunIfNew(root, run(`2026-01-0${i + 1}_${i + 1}`, { from: 'phone', gotAt: 5, device }))
  for (let i = 0; i < 2; i++) assert.deepEqual([(await phoneRuns(root)).n, (await phoneRuns(root, A)).n, (await phoneRuns(root, B)).n], [3, 2, 1])
  await writeFile(join(root, 'phone-runs.json'), JSON.stringify({ 'AAPL/2026-01-01_1.json': 100 }))
  assert.equal((await phoneRuns(root, A)).n, 2)
})
