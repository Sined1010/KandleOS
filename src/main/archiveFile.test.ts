import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createArchive } from './archiveFile.ts'
import { settleEntry, type ArchiveEntry } from '../shared/archive.ts'
import { QUANTILES } from '../shared/forecast.ts'

const DAY = 86400
const MON = Date.UTC(2026, 10, 2, 14, 30) / 1000
const NOW = MON + 60 * DAY

function entry(k: number, over: Partial<ArchiveEntry> = {}): ArchiveEntry {
  const base = MON + k * 10 * DAY
  const times = Array.from({ length: 8 }, (_, i) => base + (i + 1) * DAY)
  return {
    id: 'e' + k,
    symbol: 'AAPL',
    timeframe: '1D',
    provider: 'yahoo',
    extended: false,
    timeZone: 'America/New_York',
    createdAt: base,
    baseTime: base,
    base: 100,
    times,
    steps: times.map(() => QUANTILES.map((l) => 100 * (1 + (l - 0.5) * 0.4))),
    factor: null,
    auto: false,
    appVersion: '0.4.0',
    ...over
  }
}
const settlementOf = (e: ArchiveEntry) => {
  const s = settleEntry(e, e.times.map((time) => ({ time, open: 100, high: 100, low: 100, close: 100, volume: 1 })), NOW)
  assert.ok(typeof s === 'object')
  return s
}
const dir = () => mkdtemp(join(tmpdir(), 'kandleos-archive-'))

test('add stores one forecast per candle and due lists only finished ones', async () => {
  const a = createArchive(await dir())
  assert.equal(await a.add(entry(0)), true)
  assert.equal(await a.add({ ...entry(0), id: 'again', baseTime: entry(0).baseTime + 60 }), false)
  assert.equal(await a.add({ ...entry(1), symbol: '..' }), false)
  assert.deepEqual((await a.due(undefined, MON)).map((e) => e.id), [])
  assert.deepEqual((await a.due(undefined, NOW)).map((e) => e.id), ['e0'])
  assert.deepEqual((await a.due('MSFT', NOW)).map((e) => e.id), [])
})

test('settle updates the summary and survives a new instance', async () => {
  const d = await dir()
  const a = createArchive(d)
  await a.add(entry(0))
  await a.add(entry(1))
  await a.settle('e0', settlementOf(entry(0)))
  await a.settle('e1', 'unsettleable')
  const b = createArchive(d)
  assert.deepEqual(await b.due(undefined, NOW), [])
  const rows = Object.values(await b.summary())
  assert.equal(rows.length, 1)
  assert.equal(rows[0].settled, 1)
})

test('a half written last line is skipped and adding still works', async () => {
  const d = await dir()
  await writeFile(join(d, 'archive.jsonl'), JSON.stringify({ entry: entry(0) }) + '\n{"entry":{"id"', 'utf8')
  const a = createArchive(d)
  assert.deepEqual((await a.due(undefined, NOW)).map((e) => e.id), ['e0'])
  assert.equal(await a.add(entry(1)), true)
  assert.deepEqual((await createArchive(d).due(undefined, NOW)).map((e) => e.id), ['e0', 'e1'])
})

test('past the raw limit the oldest settled forecasts go and the summary keeps them', async () => {
  const d = await dir()
  const a = createArchive(d, 5000)
  for (let k = 0; k < 5; k++) await a.add(entry(k))
  for (let k = 0; k < 5; k++) await a.settle('e' + k, settlementOf(entry(k)))
  const text = await readFile(join(d, 'archive.jsonl'), 'utf8')
  assert.ok(text.length <= 5000, `size ${text.length}`)
  assert.ok(!text.includes('"e0"'))
  assert.equal(Object.values(await createArchive(d, 5000).summary())[0].settled, 5)
})

test('open forecasts cannot grow the file past twice the raw limit', async () => {
  const a = createArchive(await dir(), 1100)
  const added = []
  for (let k = 0; k < 5; k++) added.push(await a.add(entry(k)))
  assert.deepEqual(added, [true, true, true, false, false])
})

test('a phone may add only while few forecasts are open, and in short numbers; the window goes on', async () => {
  const d = await dir()
  const a = createArchive(d)
  const phone = { device: 'a'.repeat(36), maxOpen: 2 }
  const long = entry(0).steps.map((q) => q.map((x) => x + 1 / 3))
  assert.equal(await a.add({ ...entry(0), base: 100 + 1 / 3, steps: long }, phone, MON), true)
  assert.doesNotMatch(await readFile(join(d, 'archive.jsonl'), 'utf8'), /\.\d{7}/)
  assert.deepEqual([await a.add(entry(1), phone, MON), await a.add(entry(2), phone, MON)], [true, false])
  assert.equal(await a.add(entry(3)), true)
  await a.settle('e0', 'unsettleable')
  await a.settle('e1', 'unsettleable')
  assert.equal(await a.add(entry(2), phone, MON), true)
})

test('a summary that cannot be read (not just missing) is never overwritten with recomputed totals', async () => {
  const d = await dir()
  const a = createArchive(d)
  await a.add(entry(0))
  // A folder where the file should be: reading fails with something other than "not found", like a locked file.
  await mkdir(join(d, 'summary.json'))
  const b = createArchive(d)
  await assert.rejects(b.summary())
  await assert.rejects(b.settle('e0', settlementOf(entry(0))))
})

test('an archive that cannot be read (not just missing) is an error, not an empty one: no totals over the old, no backup without it', async () => {
  const d = await dir()
  await mkdir(join(d, 'archive.jsonl'))
  await assert.rejects(createArchive(d).summary())
  await assert.rejects(createArchive(d).exportData())
  // Held only later, while the app runs.
  const e = await dir()
  const a = createArchive(e)
  assert.equal((await a.exportData()).archive, '')
  await mkdir(join(e, 'archive.jsonl'))
  await assert.rejects(a.exportData())
})

test('export, clear and import bring the archive back', async () => {
  const a = createArchive(await dir())
  await a.add(entry(0))
  await a.settle('e0', settlementOf(entry(0)))
  await a.add(entry(1))
  const saved = await a.exportData()
  await a.clear()
  assert.deepEqual(await a.summary(), {})
  await a.importData({ archive: saved.archive + '\nnot json', summary: saved.summary })
  assert.equal(Object.values(await a.summary())[0].settled, 1)
  assert.deepEqual((await a.due(undefined, NOW)).map((e) => e.id), ['e1'])
  // A broken summary is recomputed from the lines.
  await a.importData({ archive: saved.archive, summary: { x: 1 } })
  assert.equal(Object.values(await a.summary())[0].settled, 1)
})

test('an imported summary whose counts contradict each other is recomputed (audit 08.12., F4)', async () => {
  const a = createArchive(await dir())
  await a.add(entry(0))
  await a.settle('e0', settlementOf(entry(0)))
  const saved = await a.exportData()
  const [key, row] = Object.entries(saved.summary)[0]
  const fake = (over: (r: typeof row) => void) => {
    const r = structuredClone(row)
    over(r)
    return { [key]: r }
  }
  // More hits than settled forecasts, nothing settled, more rises than cases: none of it can come from real settling.
  for (const summary of [
    fake((r) => (r.sum.shown.in80 = r.settled + 5)),
    fake((r) => (r.sum.raw.in90 = r.settled + 1)),
    fake((r) => (r.sum.dir = r.settled + 1)),
    fake((r) => (r.independent = r.settled + 1)),
    fake((r) => ((r.settled = 0), (r.independent = 0), (r.sum = { err: 0, naive: 0, dir: 0, raw: { in50: 0, in80: 0, in90: 0 }, shown: { in50: 0, in80: 0, in90: 0 } }), (r.chance = r.chance.map(() => ({ cases: 0, said: 0, rose: 0 }))))),
    fake((r) => (r.chance[0] = { cases: 1, said: 0.2, rose: 2 })),
    fake((r) => (r.chance[2] = { cases: 1, said: 3, rose: 1 })),
    // The real forecast sits in the middle group: these keep the case total right, only the group itself is off.
    fake((r) => (r.chance[1] = { ...r.chance[1], rose: r.chance[1].cases + 1 })),
    fake((r) => (r.chance[1] = { ...r.chance[1], said: r.chance[1].cases + 1 }))
  ]) {
    await a.importData({ archive: saved.archive, summary })
    assert.deepEqual(await a.summary(), saved.summary, JSON.stringify(summary).slice(0, 120))
  }
  // A real summary is taken as it is.
  await a.importData({ archive: saved.archive, summary: saved.summary })
  assert.deepEqual(await a.summary(), saved.summary)
})

// ── Security audit 25.12.: one odd forecast must not end the settling of all others ──

const lines = (...v: unknown[]) => v.map((x) => JSON.stringify(x)).join('\n')

test('forecasts with impossible times or prices are not taken in; the others still settle', async () => {
  const good = entry(0)
  const q = (x: number) => good.steps.map((s) => s.map(() => x))
  const bad = [
    { ...entry(1), times: [1e300] , steps: [good.steps[0]] },
    { ...entry(2), createdAt: 1e300 },
    { ...entry(3), steps: q(1e300) },
    { ...entry(4), base: 1e-300, steps: q(1e-300) }
  ]
  const a = createArchive(await dir())
  await a.importData({ archive: lines(...bad.map((entry) => ({ entry })), { entry: good }) }, NOW)
  assert.deepEqual((await a.due(undefined, NOW)).map((e) => e.id), ['e0'])
  for (const e of bad) assert.equal(await a.add(e), false)
})

test('a file cannot leave forecasts open for ever: none starts in the future or ends years after its start', async () => {
  const later = { ...entry(1), baseTime: NOW + 90 * DAY, times: [NOW + 91 * DAY], steps: [entry(0).steps[0]] }
  const endless = { ...entry(2), times: [MON + 5000 * DAY], steps: [entry(0).steps[0]] }
  // 64 trading hours are about two weeks.
  const hours = { ...entry(3), timeframe: '1h', times: [entry(3).baseTime + 14 * DAY], steps: [entry(0).steps[0]] }
  const a = createArchive(await dir())
  await a.importData({ archive: lines({ entry: later }, { entry: endless }, { entry: hours }) }, NOW)
  assert.deepEqual((await a.due(undefined, NOW + 9999 * DAY)).map((e) => e.id), ['e3'])
})

test('a result out of bounds closes its forecast and leaves the totals of the others alone', async () => {
  const d = await dir()
  const a = createArchive(d)
  await a.add(entry(0))
  await a.add(entry(1))
  await a.settle('e0', settlementOf(entry(0)))
  await a.settle('e1', { ...settlementOf(entry(1)), err: 1.7e308 })
  assert.deepEqual(await a.due(undefined, NOW), [])
  const rows = Object.values(await createArchive(d).summary())
  assert.deepEqual(rows.map((r) => r.settled), [1])
})

test('a phone hands over no forecast whose target is reached, and the PC sets when it was made', async () => {
  const now = MON + 2 * DAY
  const a = createArchive(await dir())
  const A = { device: 'a'.repeat(36), maxOpen: 5 }
  assert.equal(await a.add({ ...entry(0), times: [MON + DAY], steps: [entry(0).steps[0]] }, A, now), false)
  assert.equal(await a.add({ ...entry(0), createdAt: 5, device: 'b'.repeat(36) }, A, now), true)
  const [e] = await a.due(undefined, NOW)
  assert.deepEqual([e.createdAt, e.device], [now, A.device])
})

test('a phone hands over no forecast whose first half is known already', async () => {
  const a = createArchive(await dir())
  const A = { device: 'a'.repeat(36), maxOpen: 5 }
  const times = Array.from({ length: 10 }, (_, i) => MON + (i + 1) * 3600)
  const e = { ...entry(0), timeframe: '1h' as const, times, steps: times.map(() => entry(0).steps[0]) }
  assert.equal(await a.add(e, A, MON + 9 * 3600), false)
  assert.equal(await a.add(e, A, MON + 2 * 3600), true)
})

test('phone forecasts: a limit for each phone, no candle taken from the PC, and the open ones go with the phone', async () => {
  const d = await dir()
  const a = createArchive(d)
  const now = MON
  const [A, B] = ['a', 'b'].map((c) => ({ device: c.repeat(36), maxOpen: 2 }))
  const of = (id: string, symbol: string, over = {}) => ({ ...entry(0), id, symbol, ...over })
  assert.deepEqual([await a.add(of('1', 'AAPL'), A, now), await a.add(of('2', 'MSFT'), A, now), await a.add(of('3', 'NVDA'), A, now)], [true, true, false])
  assert.equal(await a.add(of('4', 'NVDA'), B, now), true)
  // The window's own forecast for a candle a phone has takes its place: the same forecast must not count twice.
  assert.equal(await a.add(of('8', 'AAPL'), B, now), false)
  assert.equal(await a.add(of('5', 'AAPL')), true)
  assert.ok(!(await a.due(undefined, NOW)).some((e) => e.id === '1'))
  assert.equal(await a.add(of('6', 'AAPL'), B, now), false)
  // Nobody but main says that one is a phone's.
  assert.equal(await a.add({ ...of('7', 'TSLA'), device: A.device }), true)
  await a.dropOpen(A.device)
  for (const x of [a, createArchive(d)]) assert.deepEqual((await x.due(undefined, NOW)).map((e) => e.id).sort(), ['4', '5', '7'])
})
