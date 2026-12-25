import test from 'node:test'
import assert from 'node:assert/strict'
import type { NewAnalysis } from '../main/analysisRun.ts'
import type { BookEntry, BookSettlement } from '../shared/analysis/book.ts'
import { createPhoneBackup, type PhoneBackupDeps } from './backup.ts'
import { EMPTY, linesOf, type PcSide } from './ownBook.ts'
import { createOwnStore } from './ownStore.ts'
import type { Files } from './storeFile.ts'

const folders = [{ id: 'f', name: 'x', symbols: ['AAPL', 'BTCUSDT'], collapsed: false }]
const storeText = (state: Record<string, unknown>) => JSON.stringify({ state, version: 8 })

function memFiles(): Files & { disk: Map<string, string> } {
  const disk = new Map<string, string>()
  return {
    disk,
    read: async (p) => disk.get(p) ?? null,
    write: async (p, s) => void disk.set(p, s),
    rename: async (a, b) => {
      disk.set(b, disk.get(a)!)
      disk.delete(a)
    },
    list: async (d) => [...new Set([...disk.keys()].filter((p) => p.startsWith(d + '/')).map((p) => p.slice(d.length + 1).split('/')[0]))],
    remove: async (p) => void disk.delete(p)
  }
}

/** A phone with its store in memory; `file` is what the user picks. */
function phone(over: Partial<PhoneBackupDeps> = {}, f = memFiles()) {
  const own = createOwnStore(f)
  const p = { store: storeText({ folders }) as string | null, file: null as string | null, saved: [] as [string, string, string?][], reloads: 0, paused: false, held: false, notices: [] as string[] }
  const api = createPhoneBackup({
    store: () => p.store,
    own: async () => own,
    holdRuns: async () => {
      p.held = true
      return () => void (p.held = false)
    },
    ownFile: async () => true,
    notice: async (text) => {
      assert.equal(p.reloads, 0, 'the reload would wipe the notice')
      p.notices.push(text)
    },
    replace: async (build) => void (p.store = build(p.store)),
    pauseSync: async () => {
      p.paused = true
      return () => void (p.paused = false)
    },
    saveAs: async (name, text, type) => {
      p.saved.push(type ? [name, text, type] : [name, text])
      return true
    },
    pickText: async () => (p.file === null ? null : { text: p.file, name: 'Datei.txt' }),
    reload: () => void p.reloads++,
    version: '1.2.0',
    now: () => new Date('2026-12-22T10:00:00Z'),
    ...over
  })
  return { p, api, own, f }
}
type Phone = ReturnType<typeof phone>

/** Saves on one phone, picks and imports on the other (or the same); gives the file's text. */
async function move(from: Phone, to: Phone): Promise<string> {
  await from.api.export(false, '')
  const text = from.p.saved.at(-1)![1]
  await bring(to, text)
  return text
}
async function bring(to: Phone, text: string) {
  to.p.file = text
  const picked = await to.api.pick()
  await to.api.apply('')
  return picked
}

test('a phone file goes round: export, change, import', async () => {
  const { p, api } = phone()
  assert.deepEqual(await api.export(false, ''), { path: 'KandleOS-Sicherung-2026-12-22.json', keys: [], left: 0, notes: [] })
  p.file = p.saved[0][1]
  p.store = storeText({ folders: [], sync: { stamps: { a: 1 }, seen: {}, bases: {} } })
  assert.deepEqual(await api.pick(), { appVersion: '1.2.0', exportedAt: '2026-12-22T10:00:00.000Z', symbols: 2, analyses: 0, hasKeys: false, from: 'phone' })
  await api.apply('')
  assert.deepEqual(JSON.parse(p.store).state, { folders, sync: { stamps: { a: 1 }, seen: {}, bases: {} } })
  assert.equal(p.reloads, 1)
  // Used up: a second tap must not import again.
  await assert.rejects(api.apply(''), /Keine Sicherung|No backup/)
})

test('a cancelled dialog changes nothing', async () => {
  const { p, api } = phone({ saveAs: async () => false })
  const before = p.store
  assert.equal(await api.export(false, ''), null)
  assert.equal(await api.pick(), null)
  await assert.rejects(api.apply(''))
  assert.deepEqual([p.store, p.reloads], [before, 0])
})

test('a file that is no backup, or one without a store, is refused and an earlier pick forgotten', async () => {
  const { p, api } = phone()
  await api.export(false, '')
  p.file = p.saved[0][1]
  await api.pick()
  for (const bad of ['{nope', JSON.stringify({ app: 'KandleOS', format: 1, appVersion: '1', exportedAt: '', store: null, analyses: [], keys: null })]) {
    p.file = bad
    await assert.rejects(api.pick(), /Keine gültige|Not a valid/)
  }
  await assert.rejects(api.apply(''), /Keine Sicherung|No backup/)
  assert.equal(p.reloads, 0)
})

test('a PC file with sealed keys is taken without them', async () => {
  const b64 = 'AAAA'
  const { p, api } = phone()
  const keys = { kdf: 'scrypt', n: 2 ** 15, r: 8, p: 1, salt: b64, iv: b64, tag: b64, data: b64 }
  p.file = JSON.stringify({ app: 'KandleOS', format: 1, appVersion: '1.1.0', exportedAt: '', store: { state: { folders: [], posAccount: 5 }, version: 8 }, analyses: [], keys })
  const picked = await api.pick()
  assert.equal(picked && 'hasKeys' in picked && picked.hasKeys, true)
  await api.apply('')
  assert.deepEqual(JSON.parse(p.store!).state, { folders: [] })
})

/** The text of a failed import: which parts are missing, never the system's own words or a path. */
const failure = async (api: Phone['api']) => {
  const text = await api.apply('').then(() => '', (e: Error) => e.message)
  assert.ok(!/ENOSPC|EIO|\/|\.json/.test(text), text)
  return text
}
const PARTS = ['AI analyses', 'Decision book', 'Watchlist and charts']
const AGAIN = 'Please import the file again; nothing gets in twice.'

test('a full disk: what is missing is said, nothing reloads, and the picked file can be tried again', async (t) => {
  t.mock.method(console, 'error', () => {})
  let full = true
  const { p, api } = phone({
    replace: async (build) => {
      if (full) throw new Error('ENOSPC: no space left, write /data/kandleos-store.json')
      p.store = build(p.store)
    }
  })
  await api.export(false, '')
  p.file = p.saved[0][1]
  await api.pick()
  // The file has neither analyses nor a book: they are not called missing.
  assert.equal(await failure(api), `Not or not completely imported: ${PARTS[2]}. ${AGAIN}`)
  assert.equal(p.reloads, 0)
  full = false
  await api.apply('')
  assert.equal(p.reloads, 1)
})

test('an unreadable own store cannot be backed up, but a backup can be imported over it', async () => {
  const { p, api } = phone()
  await api.export(false, '')
  p.file = p.saved[0][1]
  p.store = null
  await assert.rejects(api.export(false, ''), /gesperrt|locked/)
  await api.pick()
  await api.apply('')
  assert.deepEqual(JSON.parse(p.store!).state, { folders })
})

test('an import takes the store only after a running sync has saved its answer, and syncs again if it fails', async (t) => {
  t.mock.method(console, 'error', () => {})
  let full = true
  const { p, api } = phone({
    pauseSync: async () => {
      await new Promise((r) => setTimeout(r, 5))
      p.store = storeText({ folders: [], sync: { stamps: {}, seen: {}, bases: { pc: 'from the answer' } } })
      p.paused = true
      return () => void (p.paused = false)
    },
    replace: async (build) => {
      if (full) throw new Error('ENOSPC')
      p.store = build(p.store)
    }
  })
  await api.export(false, '')
  p.file = p.saved[0][1]
  await api.pick()
  assert.match(await failure(api), /Watchlist and charts/)
  assert.equal(p.paused, false)
  full = false
  await api.apply('')
  assert.equal(JSON.parse(p.store!).state.sync.bases.pc, 'from the answer')
  assert.equal(p.paused, true)
})

test('a text list is handed over as it is; it is no backup to import, and forgets one picked before', async () => {
  const { p, api } = phone()
  await api.export(false, '')
  p.file = p.saved[0][1]
  await api.pick()
  p.file = '###Tech,NASDAQ:AAPL'
  assert.deepEqual(await api.pick(), { list: p.file, name: 'Datei.txt' })
  await assert.rejects(api.apply(''), /Keine Sicherung|No backup/)
  assert.equal(p.reloads, 0)
  p.file = 'x'.repeat(1024 * 1024 + 1)
  await assert.rejects(api.pick(), /weder|neither/)
})

test('the watchlist is saved as plain text; null when cancelled', async () => {
  const { p, api } = phone()
  assert.equal(await api.exportList('###A,AAPL', 'kandleos-watchlist-2026-12-22.txt'), 'kandleos-watchlist-2026-12-22.txt')
  assert.deepEqual(p.saved, [['kandleos-watchlist-2026-12-22.txt', '###A,AAPL', 'text/plain']])
  assert.equal(await phone({ saveAs: async () => false }).api.exportList('x', 'y.txt'), null)
})

// ── Analyses and the decision book (spec 23.12.) ──

const run = (id: string, over: Record<string, unknown> = {}): NewAnalysis =>
  ({ format: 1, method: 'technical', id, symbols: ['AAPL'], report: 'r', check: { untagged: 0, mismatched: 0 }, sheet: { method: 'technical', lang: 'de', notes: [], facts: [], gaps: [] }, asOf: 1, createdAt: 1, model: 'm', provider: 'anthropic', ...over }) as unknown as NewAnalysis
const entry = (k: number, over: Partial<BookEntry> = {}): BookEntry => ({
  id: `2026-11-0${k}_${k}`, book: 'live', symbol: 'AAPL', asOf: 1000 + k, decidedAt: 2000 + k, baseTime: 1000 + k,
  timeZone: 'America/New_York', rating: 'Buy', draft: null, horizon: 'MEDIUM', reason: 'because', provider: 'anthropic',
  model: 'm', source: 'yahoo', bench: null, benchSource: null, basis: { methods: ['technical'], parts: ['a'], version: 1 }, appVersion: '1.2.0', ...over
})
const res = (e: BookEntry, ret: number): BookSettlement => ({ id: e.id, h: 20, entryTime: e.asOf + 86400, entry: 100, exitTime: e.asOf + 86400 * 21, exit: 100 + ret, ret, benchRet: null, excess: null })
const ALONE: PcSide = { pcId: null, refused: new Set(), taken: new Set() }
const lesson = { text: 'Learned.', model: 'm', writtenAt: 5 }
const [e1, e2, e3] = [1, 2, 3].map((k) => entry(k))
const pcFile = (over: Record<string, unknown>) =>
  JSON.stringify({ app: 'KandleOS', format: 1, appVersion: '1.2.0', exportedAt: '', store: { state: { folders }, version: 8 }, analyses: [], keys: null, ...over })
const known = async ({ own }: Phone) => (await own.ownIds()).map((r) => [r.id, r.origin]).sort()
const disk = ({ f }: Phone) => new Map([...f.disk].filter(([p]) => p.startsWith('ai/')))

test('lost phone: export, empty phone, import → runs, entries, results and lessons are back', async () => {
  const [old, fresh] = [phone(), phone()]
  await old.own.saveRun(run(e1.id), e1)
  await old.own.saveRun(run('2026-11-04_4', { folderId: '12345678-1234-1234-1234-123456789abc' }), null)
  await old.own.saveRun(run('2026-11-05_5'), entry(5, { book: 'test' }))
  // One result kept from the PC, the lesson on it by the phone, and one entry still open.
  await old.own.book('live').setPc('pc', { entries: [e1], settled: [res(e1, 7)], dropped: [], lessons: {} })
  await old.own.book('live').addText(linesOf({ ...EMPTY, lessons: { [e1.id]: lesson } }), 'own')
  await old.own.book('live').add(e2)
  const before = await old.own.book('live').view(ALONE)
  assert.deepEqual([before.entries.length, before.settled, before.lessons], [2, [res(e1, 7)], { [e1.id]: lesson }])

  await old.api.export(false, '')
  const picked = await bring(fresh, old.p.saved[0][1])
  assert.equal(picked && 'analyses' in picked && picked.analyses, 3)
  assert.deepEqual(await known(fresh), await known(old))
  assert.equal((await fresh.own.saved('AAPL', e1.id, null))?.report, 'r')
  for (const k of ['live', 'test'] as const) assert.deepEqual(await fresh.own.book(k).view(ALONE), await old.own.book(k).view(ALONE))
  // Still the phone's own: they go to a PC paired later.
  assert.equal(await fresh.own.book('live').mine(e2.id, ALONE), true)
  assert.equal(await fresh.own.book('live').backupText(), '')
  assert.equal(fresh.p.reloads, 1)
})

test('importing the same file twice doubles nothing', async () => {
  const [old, fresh] = [phone(), phone()]
  await old.own.saveRun(run(e1.id), e1)
  await old.own.saveRun(run(e2.id), e2, 'backup')
  const text = await move(old, fresh)
  const once = disk(fresh)
  await bring(fresh, text)
  assert.deepEqual(disk(fresh), once)
  // Nor on the phone that wrote it.
  const own = disk(old)
  await bring(old, text)
  assert.deepEqual(disk(old), own)
})

test('a PC file on the phone: runs and book show, are marked restored and keep that mark through a phone backup', async () => {
  const [a, b] = [phone(), phone()]
  await a.own.saveRun(run(e3.id), e3)
  const file = pcFile({
    analyses: [{ any: 1 }],
    // The second is not well-formed: neither counted nor taken.
    aiAnalyses: [{ ...run(e1.id), from: 'phone', gotAt: 5, device: 'd'.repeat(36) }, { ...run(e2.id), sheet: null }],
    decisions: { live: linesOf({ ...EMPTY, entries: [{ ...e1, from: 'phone', gotAt: 5, device: 'd'.repeat(36) }], settled: [{ ...res(e1, 4), by: 'phone', device: 'd'.repeat(36) }] }) + JSON.stringify({ dropped: e1.id, h: 5, manual: true, device: 'd'.repeat(36) }) + '\n', test: '', replay: linesOf({ ...EMPTY, entries: [entry(4, { book: 'replay' })] }) }
  })
  const picked = await bring(a, file)
  assert.equal(picked && 'analyses' in picked && picked.analyses, 1)
  const marks = [[e1.id, 'backup'], [e3.id, 'own']]
  assert.deepEqual(await known(a), marks)
  assert.deepEqual((await a.own.list('AAPL')).map((r) => r.id), [e3.id, e1.id])

  await a.own.beforeRun('anthropic')
  await move(a, b)
  assert.deepEqual(await known(b), marks)
  // The note on where the data goes shows again on another phone.
  assert.deepEqual([await a.own.asked(), await b.own.asked()], [['anthropic'], []])
  // Which phone it came from stays at the PC.
  assert.equal([...disk(a).values(), ...disk(b).values()].join('').includes('d'.repeat(36)), false)
  for (const { own } of [a, b]) {
    const view = await own.book('live').view(ALONE)
    assert.deepEqual([view.entries.map((e) => e.id), view.settled, view.dropped], [[e3.id, e1.id], [{ ...res(e1, 4), by: 'phone' }], [{ id: e1.id, h: 5, manual: true }]])
    assert.ok((await own.book('live').backupText()).includes(e1.id))
    assert.ok(!(await own.book('live').ownText()).includes(e1.id))
  }
})

test('what the phone has wins over the file, and its place stays', async () => {
  const { api, p, own } = phone()
  await own.saveRun(run(e1.id, { report: 'mine' }), e1)
  await own.book('live').addText(linesOf({ ...EMPTY, settled: [res(e1, 5)] }), 'own')
  await own.saveRun(run(e2.id, { report: 'restored' }), e2, 'backup')
  await own.book('live').addText(linesOf({ ...EMPTY, settled: [res(e2, 6)] }), 'backup')
  const theirs = {
    aiAnalyses: [run(e1.id, { report: 'file' }), run(e2.id, { report: 'file' })],
    decisions: { live: linesOf({ ...EMPTY, entries: [e1, e2].map((e) => ({ ...e, rating: 'Sell' as const })), settled: [res(e1, 1), res(e2, 1)] }) }
  }
  const before = await own.book('live').view(ALONE)
  // From the PC, and from a phone that calls both its own.
  for (const from of [{}, { from: 'phone', restored: [] }]) {
    p.file = pcFile({ ...theirs, ...from })
    await api.pick()
    await api.apply('')
    assert.deepEqual((await own.list('AAPL')).map((r) => r.report), ['restored', 'mine'])
    assert.deepEqual(await own.book('live').view(ALONE), before)
  }
  assert.deepEqual((await own.ownIds()).map((r) => r.origin).sort(), ['backup', 'own'])
})

test('no key and no PC copy is in a phone file', async () => {
  const ph = phone()
  ph.p.store = storeText({ folders, finnhubKey: 'test-key-123', sync: { stamps: {}, seen: {}, bases: { 'pc-id-9': [] } } })
  await ph.own.saveRun(run(e1.id), e1)
  await ph.own.setPcRuns('pc-id-9', 'AAPL', [run(e2.id)])
  await ph.own.book('live').setPc('pc-id-9', { entries: [e1, e2], settled: [], dropped: [], lessons: {} })
  await ph.own.noteSent('pc-id-9', { runs: { [e1.id]: { ok: true } }, entries: {} })
  await ph.api.export(false, '')
  const text = ph.p.saved[0][1]
  assert.ok(text.includes(e1.id))
  for (const no of ['test-key-123', 'pc-id-9', e2.id]) assert.ok(!text.includes(no), no)
})

test('runs and book come before the store, and a disk full on the way leaves a file that can be imported again; each time it says what is missing', async (t) => {
  t.mock.method(console, 'error', () => {})
  const [old, fresh] = [phone(), phone()]
  for (const e of [e1, e2]) await old.own.saveRun(run(e.id), e)
  await old.api.export(false, '')
  fresh.p.store = storeText({ folders: [] })
  fresh.p.file = old.p.saved[0][1]
  const write = fresh.f.write
  let paused = false
  const rest = 'Everything else in the file was imported.'
  const stop = async (at: string) => {
    fresh.f.write = async (p, s) => (p.startsWith(at) ? Promise.reject(new Error('ENOSPC: no space left, write /data/' + p)) : write(p, s))
    await fresh.api.pick()
    return failure(fresh.api)
  }
  assert.equal(await stop('ai/runs/'), `Not or not completely imported: ${PARTS.join(', ')}. ${AGAIN}`)
  assert.deepEqual([await known(fresh), fresh.p.reloads], [[], 0])
  assert.equal(await stop('ai/book-live'), `Not or not completely imported: ${PARTS.slice(1).join(', ')}. ${rest} ${AGAIN}`)
  assert.deepEqual([(await known(fresh)).length, fresh.p.reloads], [2, 0])
  for (const p of [...fresh.f.disk.keys()]) fresh.f.disk.delete(p)
  for (let n = 0; ; n++) {
    let left = n
    fresh.f.write = async (p, s) => {
      paused ||= !fresh.p.paused
      if (left-- <= 0) throw new Error('ENOSPC: no space left, write /data/' + p)
      await write(p, s)
    }
    await fresh.api.pick()
    const text = await failure(fresh.api)
    if (!text) break
    const there = [(await known(fresh)).length === 2, (await fresh.own.book('live').view(ALONE)).entries.length === 2, false]
    // Whatever is not there is named, and what is not named is there.
    PARTS.forEach((part, i) => assert.ok(there[i] || text.includes(part), `${part} after ${n} writes: ${text}`))
    assert.deepEqual([fresh.p.reloads, fresh.p.paused, JSON.parse(fresh.p.store!).state.folders], [0, false, []], `after ${n} writes`)
  }
  assert.equal(paused, false, 'written while a sync could run')
  assert.deepEqual(JSON.parse(fresh.p.store!).state.folders, folders)
  assert.deepEqual(await known(fresh), await known(old))
  assert.deepEqual(await fresh.own.book('live').view(ALONE), await old.own.book('live').view(ALONE))
})

// ── Files on the phone that cannot be read (review 23.12.) ──

/** The app started again on the same files, where reading `bad` fails for good; `writes`: what was written after it. */
function damaged({ f }: Phone, bad: string, over: Partial<PhoneBackupDeps> = {}) {
  const writes: string[] = []
  const gone = async (p: string) => {
    if (p === bad) throw new Error('EIO ' + p)
  }
  const files = {
    ...f,
    read: async (p: string) => (await gone(p), f.read(p)),
    list: async (p: string) => (await gone(p), f.list(p)),
    write: async (p: string, s: string) => (writes.push(p), f.write(p, s)),
    rename: async (a: string, b: string) => (writes.push(b), f.rename(a, b))
  }
  return { ...phone(over, files), writes }
}
const RUN = (e: BookEntry) => `ai/runs/AAPL/${e.id}.json`
const testEntry = entry(3, { book: 'test' })
async function filled() {
  const ph = phone()
  await ph.own.saveRun(run(e1.id), e1)
  await ph.own.saveRun(run(e2.id), null)
  await ph.own.saveRun(run(e3.id), testEntry)
  return ph
}
const inFile = (text: string) => {
  const v = JSON.parse(text)
  return { runs: v.aiAnalyses.map((a: { id: string }) => a.id), live: v.decisions.live.includes(e1.id), test: v.decisions.test.includes(e3.id), store: v.store.state.folders.length }
}
const all = { runs: [e3.id, e2.id, e1.id], live: true, test: true, store: 1 }

test('a file that cannot be read never keeps the rest from being saved, and what is missing is named', async () => {
  const half = (ph: Phone) => void ph.f.disk.set(RUN(e2), ph.f.disk.get(RUN(e2))!.slice(0, 40))
  for (const [bad, prepare, want, note] of [
    [RUN(e2), null, { ...all, runs: [e3.id, e1.id] }, /^(1 Analyse ließ sich nicht lesen|1 analysis could not be read)/],
    // Half a run file, or JSON that is no run: a paid run is missing.
    ['', half, { ...all, runs: [e3.id, e1.id] }, /^(1 Analyse ließ sich nicht lesen|1 analysis could not be read)/],
    ['', (ph: Phone) => void ph.f.disk.set(RUN(e2), '{}'), { ...all, runs: [e3.id, e1.id] }, /^(1 Analyse ließ sich nicht lesen|1 analysis could not be read)/],
    ['ai/book-test.txt', null, { ...all, test: false }, /Entscheidungs-Buch|decision book/],
    ['ai/pending.json', null, all, /Speicher der KI-Analysen|storage of the AI analyses/],
    ['ai/runs/AAPL', null, { ...all, runs: [] }, /Speicher der KI-Analysen|storage of the AI analyses/]
  ] as const) {
    const old = await filled()
    prepare?.(old)
    const ph = damaged(old, bad)
    const saved = await ph.api.export(false, '')
    assert.deepEqual(inFile(ph.p.saved[0][1]), want, bad)
    assert.equal(saved?.left, 0)
    assert.equal(saved?.notes.length, 1, bad)
    assert.match(saved!.notes[0], note)
  }
})

test('a run here that cannot be read is skipped and named before the reload; the rest of the file comes in', async () => {
  const source = await filled()
  await source.api.export(false, '')
  const here = phone()
  await here.own.saveRun(run(e1.id, { report: 'mine' }), null)
  here.p.store = storeText({ folders: [] })
  const before = here.f.disk.get(RUN(e1))
  const ph = damaged(here, RUN(e1))
  await bring(ph, source.p.saved[0][1])
  assert.equal(here.f.disk.get(RUN(e1)), before)
  assert.deepEqual([...(await known(phone({}, here.f)))].map(([id]) => id), [e1.id, e2.id, e3.id])
  assert.deepEqual((await ph.own.book('live').view(ALONE)).entries, [e1])
  assert.deepEqual([JSON.parse(ph.p.store!).state.folders, ph.p.reloads, ph.p.notices.length], [folders, 1, 1])
  assert.match(ph.p.notices[0], /^(1 Analyse wurde nicht übernommen|1 analysis was not imported)/)
})

test('a run left out is still named when a later part of the import fails', async (t) => {
  t.mock.method(console, 'error', () => {})
  const source = await filled()
  await source.api.export(false, '')
  for (const at of ['store', 'book']) {
    const here = phone()
    await here.own.saveRun(run(e1.id, { report: 'mine' }), null)
    const ph = damaged(here, RUN(e1), at === 'store' ? { replace: () => Promise.reject(new Error('ENOSPC')) } : {})
    const write = ph.f.write
    if (at === 'book') ph.f.write = (p, s) => (p.startsWith('ai/book') ? Promise.reject(new Error('ENOSPC')) : write(p, s))
    ph.p.file = source.p.saved[0][1]
    await ph.api.pick()
    const text = await failure(ph.api)
    assert.match(text, /^1 analysis was not imported: .* Not or not completely imported: /, at)
    assert.ok(text.includes(PARTS[2]) && text.includes('Decision book') === (at === 'book'), text)
    assert.deepEqual([ph.p.reloads, ph.p.notices], [0, []])
  }
})

test('a book here that cannot be read stays as it is and is named; runs, the other book and the store come in', async () => {
  const source = await filled()
  await source.api.export(false, '')
  for (const bad of ['ai/book-live.txt', 'ai/kept-live.txt', 'ai/backup-book-live.txt']) {
    const here = phone()
    await here.own.book('live').add(e2)
    const ph = damaged(here, bad)
    await bring(ph, source.p.saved[0][1])
    assert.ok(!ph.writes.some((p) => p.includes('-live.txt')), bad)
    assert.deepEqual((await known(ph)).map(([id]) => id), [e1.id, e2.id, e3.id])
    assert.deepEqual((await ph.own.book('test').view(ALONE)).entries, [testEntry])
    assert.deepEqual([JSON.parse(ph.p.store!).state.folders, ph.p.reloads, ph.p.notices.length], [folders, 1, 1])
    assert.match(ph.p.notices[0], /Entscheidungs-Buch|decision book/)
  }
})

test('an unreadable marker of unfinished runs stops no import and is left alone', async (t) => {
  t.mock.method(console, 'error', () => {})
  const source = await filled()
  await source.api.export(false, '')
  const base = phone()
  const ph = damaged(base, 'ai/pending.json')
  // A full disk still stops it, and only this time.
  const write = ph.f.write
  ph.f.write = async () => {
    throw new Error('ENOSPC')
  }
  await assert.rejects(bring(ph, source.p.saved[0][1]), /AI analyses/)
  assert.equal(ph.p.reloads, 0)
  ph.f.write = write
  await bring(ph, source.p.saved[0][1])
  assert.ok(!ph.writes.some((p) => p.startsWith('ai/pending.json')))
  const after = phone({}, base.f)
  assert.equal((await known(after)).length, 3)
  assert.deepEqual((await after.own.book('live').view(ALONE)).entries, [e1])
  assert.deepEqual([ph.p.reloads, ph.p.notices], [1, []])
})

test('a broken run file here is replaced by the good one from the file; a broken one in the file is named', async () => {
  const source = await filled()
  await source.api.export(false, '')
  for (const broken of ['{"format":1,"id"', '{}']) {
    const here = await filled()
    here.f.disk.set(RUN(e1), broken)
    await bring(here, source.p.saved[0][1])
    assert.equal((await here.own.saved('AAPL', e1.id, null))?.report, 'r')
    assert.deepEqual([await known(here), here.p.notices], [await known(source), []])
  }
  const v = JSON.parse(source.p.saved[0][1])
  v.aiAnalyses[0] = { id: e3.id }
  const fresh = phone()
  await bring(fresh, JSON.stringify(v))
  assert.equal((await known(fresh)).length, 2)
  assert.match(fresh.p.notices[0], /^(1 Analyse in der Datei ist beschädigt|1 analysis in the file is damaged)/)
})

test('no import while an own analysis runs, as the reload would end it; until the import is through none can start', async (t) => {
  t.mock.method(console, 'error', () => {})
  const source = await filled()
  await source.api.export(false, '')
  let running = true
  const ph = phone({ holdRuns: async () => (running ? null : ((ph.p.held = true), () => void (ph.p.held = false))) })
  const store = ph.p.store
  ph.p.file = source.p.saved[0][1]
  await ph.api.pick()
  await assert.rejects(ph.api.apply(''), /läuft gerade eine Analyse|analysis is running/)
  assert.deepEqual([ph.p.store, disk(ph).size, ph.p.paused, ph.p.reloads], [store, 0, false, 0])
  // The same file goes in once the run is through; a failed import lets runs start again.
  running = false
  const write = ph.f.write
  ph.f.write = async () => {
    assert.equal(ph.p.held, true)
    throw new Error('ENOSPC')
  }
  assert.match(await failure(ph.api), /AI analyses/)
  assert.deepEqual([ph.p.held, ph.p.paused], [false, false])
  ph.f.write = write
  await ph.api.apply('')
  assert.deepEqual([ph.p.held, ph.p.reloads], [true, 1])
})

test('a file cannot hide the own runs and entries behind ones from the future; what stays out is named', async () => {
  const a = phone()
  const far = { ...entry(2), id: '9999-12-31_9', decidedAt: Date.UTC(2027, 0, 1) }
  const picked = await bring(a, pcFile({ aiAnalyses: [run(e1.id), run('9999-12-31_9'), run('2026-12-21_9', { createdAt: 9e15 })], decisions: { live: linesOf({ ...EMPTY, entries: [e1, far] }) } }))
  assert.equal(picked && 'analyses' in picked && picked.analyses, 1)
  assert.deepEqual((await a.own.list('AAPL')).map((r) => r.id), [e1.id])
  assert.deepEqual((await a.own.book('live').view(ALONE)).entries.map((e) => e.id), [e1.id])
  assert.match(a.p.notices.join(' '), /^2 .*(Zukunft|future).*: 1$/s)
})

test('a phone file the user does not call their own: its runs and entries never count as this phone\'s', async () => {
  for (const mine of [true, false]) {
    let asked = 0
    const ph = phone({ ownFile: async () => (asked++, mine) })
    await bring(ph, pcFile({ from: 'phone', restored: [], aiAnalyses: [run(e1.id)], decisions: { live: linesOf({ ...EMPTY, entries: [e1] }) } }))
    assert.deepEqual(await known(ph), [[e1.id, mine ? 'own' : 'backup']])
    assert.equal((await ph.own.book('live').ownText()).includes(e1.id), mine)
    // Only asked when there is something to tell apart.
    await bring(ph, pcFile({ from: 'phone', restored: [] }))
    await bring(ph, pcFile({ aiAnalyses: [run(e2.id)] }))
    assert.equal(asked, 1)
  }
})

test('leaving the question whose file it is brings nothing in; the same file can be answered again', async () => {
  let answer: boolean | null = null
  const ph = phone({ ownFile: async () => answer })
  const file = pcFile({ from: 'phone', restored: [], aiAnalyses: [run(e1.id)] })
  await assert.rejects(bring(ph, file))
  assert.deepEqual([await known(ph), ph.p.reloads], [[], 0])
  answer = true
  await ph.api.apply('')
  assert.deepEqual(await known(ph), [[e1.id, 'own']])
})

test('a run beyond the limits of the hand-over is not restored on the phone either', async () => {
  const ph = phone()
  const big = run(e1.id)
  const file = pcFile({ aiAnalyses: [{ ...big, sheet: { ...(big as unknown as { sheet: object }).sheet, notes: ['x'.repeat(5000)] } }, { ...run(e2.id), durationSec: -1 }, run(e3.id)] })
  const picked = await bring(ph, file)
  assert.equal(picked && 'analyses' in picked && picked.analyses, 1)
})
