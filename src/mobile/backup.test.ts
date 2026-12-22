import test from 'node:test'
import assert from 'node:assert/strict'
import { createPhoneBackup, type PhoneBackupDeps } from './backup.ts'

const folders = [{ id: 'f', name: 'x', symbols: ['AAPL', 'BTCUSDT'], collapsed: false }]
const storeText = (state: Record<string, unknown>) => JSON.stringify({ state, version: 8 })

/** A phone with its store in memory; `file` is what the user picks. */
function phone(over: Partial<PhoneBackupDeps> = {}) {
  const p = { store: storeText({ folders }) as string | null, file: null as string | null, saved: [] as [string, string, string?][], reloads: 0, paused: false }
  const api = createPhoneBackup({
    store: () => p.store,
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
  return { p, api }
}

test('a phone file goes round: export, change, import', async () => {
  const { p, api } = phone()
  assert.deepEqual(await api.export(false, ''), { path: 'KandleOS-Sicherung-2026-12-22.json', keys: [] })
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

test('a full disk: the error is passed on, nothing reloads, and the picked file can be tried again', async () => {
  let full = true
  const { p, api } = phone({
    replace: async (build) => {
      if (full) throw new Error('ENOSPC')
      p.store = build(p.store)
    }
  })
  await api.export(false, '')
  p.file = p.saved[0][1]
  await api.pick()
  await assert.rejects(api.apply(''), /ENOSPC/)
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

test('an import takes the store only after a running sync has saved its answer, and syncs again if it fails', async () => {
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
  await assert.rejects(api.apply(''), /ENOSPC/)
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
