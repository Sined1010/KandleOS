// An import on one of two paired devices, with the real file check, the real merge and the stamping of services/sync.ts.
import test from 'node:test'
import assert from 'node:assert/strict'
import { DEFAULT_INDICATORS } from '../renderer/src/lib/indicatorDefaults.ts'
import { importedStore, parseBackup, phoneBackup, type Device } from './backup.ts'
import { answerSync, emptySync, receiveSync, stampChanges, SYNC_FORMAT, unitsOf, type SyncSlice, type SyncState } from './sync.ts'

type State = SyncSlice & { sync: SyncState }
type Dev = { id: string; kind: Device; s: State }

const state = (symbols: string[], lines: [string, number][], alarm: string): State => ({
  folders: [{ id: 'f1', name: 'Crypto', symbols, collapsed: false }],
  pinned: [],
  names: {},
  tabs: [{ id: 't1', symbol: 'BTC', timeframe: '1h', range: null }],
  drawings: { 't1:BTC': lines.map(([id, price]) => ({ id, type: 'hline', price })) },
  charts: [],
  indicators: DEFAULT_INDICATORS,
  alarms: [{ id: alarm, symbol: 'BTC', op: 'above', price: 999, createdAt: 1 }],
  sync: emptySync()
})
const OLD = () => state(['BTC', 'ALT'], [['weg', 100], ['verschoben', 1]], 'alarmAlt')
const NEW = () => state(['BTC', 'NEU'], [['neu', 300], ['verschoben', 2]], 'alarmNeu')

let clock = 1_000_000
const stamp = (d: Dev, now: number) => {
  const units = unitsOf(d.s)
  d.s.sync = { ...d.s.sync, stamps: stampChanges(d.s.sync.seen, units, d.s.sync.stamps, now), seen: units }
}
function sync(pc: Dev, phone: Dev): void {
  const now = (clock += 1000)
  stamp(pc, now)
  stamp(phone, now)
  const sent = unitsOf(phone.s)
  const req = { format: SYNC_FORMAT, units: sent, stamps: phone.s.sync.stamps, phoneNow: now, baseId: phone.s.sync.bases.pc?.[0]?.id ?? null }
  const a = answerSync(pc.s, pc.s.sync, phone.id, req, now, { fromPhone: 'Tab vom Handy', clash: ' (Handy)' })
  pc.s = { ...a.slice, sync: a.sync }
  const r = receiveSync(phone.s, phone.s.sync, 'pc', sent, a.reply, now)
  phone.s = { ...r.slice, sync: r.sync }
}
const stored = (d: Dev) => JSON.stringify({ state: d.s, version: 8 })
const backupOf = (d: Dev) =>
  d.kind === 'phone'
    ? phoneBackup(stored(d), '1.2.0', new Date())
    : JSON.stringify({ app: 'KandleOS', format: 1, appVersion: '1.2.0', exportedAt: '', store: JSON.parse(stored(d)), analyses: [], keys: null })
const importInto = (d: Dev, file: string) => {
  const s = JSON.parse(importedStore(parseBackup(file), stored(d), d.kind)!).state
  d.s = { ...s, sync: { ...emptySync(), ...s.sync } }
}
const seen = (d: Dev) => ({
  symbols: d.s.folders.map((f) => f.symbols),
  lines: (d.s.drawings['t1:BTC'] ?? []).map((l) => `${l.id}@${(l as { price: number }).price}`).sort(),
  alarms: d.s.alarms.map((a) => a.id),
  charts: d.s.charts.map((c) => c.name)
})
const only = (s: State) => seen({ id: '', kind: 'pc', s })

/** Backups of both devices in the old state, then `syncs` syncs with the new one. */
function pair(syncs: number, phones = ['phone']) {
  const pc: Dev = { id: 'pc', kind: 'pc', s: OLD() }
  const all: Dev[] = phones.map((id) => ({ id, kind: 'phone', s: OLD() }))
  for (const p of all) sync(pc, p)
  const files = { pc: backupOf(pc), phone: backupOf(all[0]) }
  pc.s = { ...NEW(), sync: pc.s.sync }
  for (let i = 0; i < syncs; i++) for (const p of all) sync(pc, p)
  assert.deepEqual(seen(all[0]), only(NEW()))
  return { pc, phones: all, files }
}

for (const target of ['phone', 'pc'] as const)
  test(`an import on the ${target} replaces the state on both`, () => {
    // The PC keeps three bases: a file made one sync ago and one made long ago take different ways through the merge.
    for (const syncs of [1, 10])
      for (const from of ['pc', 'phone'] as const) {
        const { pc, phones, files } = pair(syncs)
        importInto(target === 'pc' ? pc : phones[0], files[from])
        sync(pc, phones[0])
        assert.deepEqual([seen(pc), seen(phones[0])], [only(OLD()), only(OLD())], `file from ${from}, ${syncs} syncs`)
      }
  })

test('what the other device added since the last sync stays', () => {
  const { pc, phones, files } = pair(3)
  importInto(phones[0], files.pc)
  pc.s.drawings['t1:BTC'].push({ id: 'pcOffline', type: 'hline', price: 7 })
  sync(pc, phones[0])
  const want = { ...only(OLD()), lines: ['pcOffline@7', 'verschoben@1', 'weg@100'] }
  assert.deepEqual([seen(pc), seen(phones[0])], [want, want])
})

test('an import on the PC reaches two paired phones', () => {
  const { pc, phones, files } = pair(5, ['p1', 'p2'])
  importInto(pc, files.pc)
  for (const p of phones) sync(pc, p)
  assert.deepEqual([pc, ...phones].map(seen), [only(OLD()), only(OLD()), only(OLD())])
})
