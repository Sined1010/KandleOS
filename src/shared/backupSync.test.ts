// An import on one of two paired devices, with the real file check, the real merge and the stamping of services/sync.ts.
import test from 'node:test'
import assert from 'node:assert/strict'
import { DEFAULT_INDICATORS } from '../renderer/src/lib/indicatorDefaults.ts'
import { importedStore, parseBackup, phoneBackup, type Device } from './backup.ts'
import { answerSync, checkSyncRequest, emptySync, receiveSync, stampChanges, syncRequest, unitsOf, type SyncSlice, type SyncState } from './sync.ts'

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
/** `lost`: the PC merged and answered, but the answer never reached the phone. */
function sync(pc: Dev, phone: Dev, lost = false): void {
  const now = (clock += 1000)
  stamp(pc, now)
  stamp(phone, now)
  const sent = unitsOf(phone.s)
  const req = checkSyncRequest(syncRequest(sent, phone.s.sync, 'pc', now))!
  const a = answerSync(pc.s, pc.s.sync, phone.id, req, now, { fromPhone: 'Tab vom Handy', clash: ' (Handy)' })
  pc.s = { ...a.slice, sync: a.sync }
  if (lost) return
  const r = receiveSync(phone.s, phone.s.sync, 'pc', sent, a.reply, now)
  phone.s = { ...r.slice, sync: r.sync }
}
const stored = (d: Dev) => JSON.stringify({ state: d.s, version: 8 })
const backupOf = async (d: Dev) =>
  d.kind === 'phone'
    ? (await phoneBackup(stored(d), '1.2.0', new Date(), { runs: [], decisions: {}, restored: [] })).text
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
async function pair(syncs: number, phones = ['phone']) {
  const pc: Dev = { id: 'pc', kind: 'pc', s: OLD() }
  const all: Dev[] = phones.map((id) => ({ id, kind: 'phone', s: OLD() }))
  for (const p of all) sync(pc, p)
  const files = { pc: await backupOf(pc), phone: await backupOf(all[0]) }
  pc.s = { ...NEW(), sync: pc.s.sync }
  for (let i = 0; i < syncs; i++) for (const p of all) sync(pc, p)
  assert.deepEqual(seen(all[0]), only(NEW()))
  return { pc, phones: all, files }
}

for (const target of ['phone', 'pc'] as const)
  test(`an import on the ${target} replaces the state on both`, async () => {
    // The PC keeps three bases: a file made one sync ago and one made long ago take different ways through the merge.
    for (const syncs of [1, 10])
      for (const from of ['pc', 'phone'] as const) {
        const { pc, phones, files } = await pair(syncs)
        importInto(target === 'pc' ? pc : phones[0], files[from])
        sync(pc, phones[0])
        assert.deepEqual([seen(pc), seen(phones[0])], [only(OLD()), only(OLD())], `file from ${from}, ${syncs} syncs`)
      }
  })

test('what the other device added since the last sync stays', async () => {
  const { pc, phones, files } = await pair(3)
  importInto(phones[0], files.pc)
  pc.s.drawings['t1:BTC'].push({ id: 'pcOffline', type: 'hline', price: 7 })
  sync(pc, phones[0])
  const want = { ...only(OLD()), lines: ['pcOffline@7', 'verschoben@1', 'weg@100'] }
  assert.deepEqual([seen(pc), seen(phones[0])], [want, want])
})

test('an import on the PC reaches two paired phones', async () => {
  const { pc, phones, files } = await pair(5, ['p1', 'p2'])
  importInto(pc, files.pc)
  for (const p of phones) sync(pc, p)
  assert.deepEqual([pc, ...phones].map(seen), [only(OLD()), only(OLD()), only(OLD())])
})

// Both hold line A and B; on the phone B is deleted and N drawn, and the PC takes that over, but its answers get lost.
async function lostAnswers(times: number) {
  const pc: Dev = { id: 'pc', kind: 'pc', s: state(['BTC'], [['A', 1], ['B', 2]], 'al') }
  const phone: Dev = { id: 'phone', kind: 'phone', s: structuredClone(pc.s) }
  sync(pc, phone)
  const file = await backupOf(phone)
  phone.s.drawings['t1:BTC'] = state([], [['A', 1], ['N', 9]], '').drawings['t1:BTC']
  for (let i = 0; i < times; i++) sync(pc, phone, true)
  assert.deepEqual(seen(pc).lines, times ? ['A@1', 'N@9'] : ['A@1', 'B@2'])
  return { pc, phone, file }
}

for (const target of ['phone', 'pc'] as const)
  test(`an import on the ${target} also counts on both after answers of the PC got lost`, async () => {
    // Five: more than the PC keeps bases.
    for (const times of [1, 2, 5]) {
      const { pc, phone, file } = await lostAnswers(times)
      importInto(target === 'pc' ? pc : phone, file)
      for (const round of [1, 2]) {
        sync(pc, phone)
        assert.deepEqual([seen(pc).lines, seen(phone).lines], [['A@1', 'B@2'], ['A@1', 'B@2']], `${times} lost, round ${round}`)
      }
    }
  })

test('an import whose first sync loses its answer too still counts on both', async () => {
  const { pc, phone, file } = await lostAnswers(1)
  importInto(phone, file)
  sync(pc, phone, true)
  assert.deepEqual(seen(pc).lines, ['A@1', 'B@2'])
  sync(pc, phone)
  assert.deepEqual([seen(pc).lines, seen(phone).lines], [['A@1', 'B@2'], ['A@1', 'B@2']])
})

test('an import on the PC also counts where both had touched the same entry before the answer got lost', async () => {
  const lines = (l: [string, number][]) => state([], l, '').drawings['t1:BTC']
  for (const onPhone of [[], [['A', 3]]] as [string, number][][]) {
    const pc: Dev = { id: 'pc', kind: 'pc', s: state(['BTC'], [['A', 1]], 'al') }
    const phone: Dev = { id: 'phone', kind: 'phone', s: structuredClone(pc.s) }
    sync(pc, phone)
    const file = await backupOf(pc)
    phone.s.drawings['t1:BTC'] = lines(onPhone)
    stamp(phone, clock + 100)
    pc.s.drawings['t1:BTC'] = lines([['A', 2]])
    sync(pc, phone, true)
    // The later change of the PC, or its change against a delete, won.
    assert.deepEqual(seen(pc).lines, ['A@2'])
    importInto(pc, file)
    sync(pc, phone)
    assert.deepEqual([seen(pc).lines, seen(phone).lines], [['A@1'], ['A@1']])
  }
})

test('an import on the PC survives a second lost answer after the phone changed and then deleted the entry', async () => {
  const { pc, phone } = await lostAnswers(0)
  phone.s.drawings['t1:BTC'] = state([], [['A', 5]], '').drawings['t1:BTC']
  sync(pc, phone, true)
  phone.s.drawings['t1:BTC'] = []
  const s = { ...pc.s, drawings: { 't1:BTC': state([], [['A', 1]], '').drawings['t1:BTC'] } }
  importInto(pc, await backupOf({ ...pc, s }))
  for (let i = 0; i < 3; i++) sync(pc, phone, i === 0)
  assert.deepEqual([seen(pc).lines, seen(phone).lines], [['A@1'], ['A@1']])
})

// What one device did to line A since the last sync (null: deleted), unseen by the other one, which imports a file that
// still has A as at that sync.
for (const target of ['phone', 'pc'] as const)
  test(`an import on the ${target} brings back what the other device deleted or changed meanwhile`, async () => {
    for (const edit of [null, 5])
      for (const from of ['pc', 'phone'] as const) {
        const pc: Dev = { id: 'pc', kind: 'pc', s: state(['BTC', 'ALT'], [['A', 1], ['B', 2]], 'al') }
        const phone: Dev = { id: 'phone', kind: 'phone', s: structuredClone(pc.s) }
        sync(pc, phone)
        const file = await backupOf(from === 'pc' ? pc : phone)
        const [here, other] = target === 'pc' ? [pc, phone] : [phone, pc]
        other.s.drawings['t1:BTC'] = state([], [...(edit ? [['A', edit]] : []), ['B', 2], ['Neu', 3]] as [string, number][], '').drawings['t1:BTC']
        if (!edit) other.s.folders[0].symbols = ['BTC']
        stamp(other, clock + 100)
        importInto(here, file)
        stamp(here, clock + 200)
        for (const round of [1, 2]) {
          sync(pc, phone)
          for (const d of [pc, phone]) assert.deepEqual([seen(d).lines, seen(d).symbols], [['A@1', 'B@2', 'Neu@3'], [['BTC', 'ALT']]], `${d.id}, file from ${from}, ${edit}, round ${round}`)
        }
      }
  })

/** The phone imports line A, which the PC had deleted; the PC takes it, but `lost` answers get lost. */
async function importedOverDelete() {
  const pc: Dev = { id: 'pc', kind: 'pc', s: state(['BTC'], [['A', 1]], 'al') }
  const phone: Dev = { id: 'phone', kind: 'phone', s: structuredClone(pc.s) }
  sync(pc, phone)
  const file = await backupOf(phone)
  pc.s.drawings['t1:BTC'] = []
  importInto(phone, file)
  sync(pc, phone, true)
  assert.deepEqual(seen(pc).lines, ['A@1'])
  pc.s.drawings['t1:BTC'] = []
  return { pc, phone, file }
}

test('the phone asking again after a lost answer does not bring back what the PC deleted after the import', async () => {
  const { pc, phone } = await importedOverDelete()
  sync(pc, phone)
  assert.deepEqual([seen(pc).lines, seen(phone).lines], [[], []])
})

test('a second import after a lost answer counts again', async () => {
  const { pc, phone, file } = await importedOverDelete()
  clock += 1000
  importInto(phone, file)
  sync(pc, phone)
  assert.deepEqual([seen(pc).lines, seen(phone).lines], [['A@1'], ['A@1']])
})

test('an import counts once: what is deleted after the next sync stays deleted', async () => {
  for (const target of ['phone', 'pc'] as const) {
    const pc: Dev = { id: 'pc', kind: 'pc', s: state(['BTC'], [['A', 1]], 'al') }
    const phone: Dev = { id: 'phone', kind: 'phone', s: structuredClone(pc.s) }
    sync(pc, phone)
    importInto(target === 'pc' ? pc : phone, await backupOf(phone))
    sync(pc, phone)
    ;(target === 'pc' ? phone : pc).s.drawings['t1:BTC'] = []
    sync(pc, phone)
    assert.deepEqual([seen(pc).lines, seen(phone).lines], [[], []], target)
  }
})

test('an import on one phone or the PC also beats what a second phone deleted before it synced', async () => {
  for (const target of ['p1', 'pc']) {
    const pc: Dev = { id: 'pc', kind: 'pc', s: state(['BTC'], [['A', 1]], 'al') }
    const [p1, p2] = ['p1', 'p2'].map((id): Dev => ({ id, kind: 'phone', s: structuredClone(pc.s) }))
    for (const p of [p1, p2]) sync(pc, p)
    const file = await backupOf(p1)
    p2.s.drawings['t1:BTC'] = []
    importInto(target === 'pc' ? pc : p1, file)
    for (const p of [p1, p2, p1]) sync(pc, p)
    assert.deepEqual([pc, p1, p2].map((d) => seen(d).lines), [['A@1'], ['A@1'], ['A@1']], target)
  }
})

test('an import on the PC brings back what a phone had sent, lost the answer to and deleted again', async () => {
  const { pc, phone } = await lostAnswers(1)
  const file = await backupOf(pc)
  phone.s.drawings['t1:BTC'] = state([], [['A', 1]], '').drawings['t1:BTC']
  stamp(phone, clock + 100)
  importInto(pc, file)
  sync(pc, phone)
  assert.deepEqual([seen(pc).lines, seen(phone).lines], [['A@1', 'N@9'], ['A@1', 'N@9']])
})

test('an import on the PC counts once, also when the first answer after it got lost', async () => {
  const pc: Dev = { id: 'pc', kind: 'pc', s: state(['BTC'], [['A', 1]], 'al') }
  const phone: Dev = { id: 'phone', kind: 'phone', s: structuredClone(pc.s) }
  sync(pc, phone)
  importInto(pc, await backupOf(pc))
  sync(pc, phone, true)
  phone.s.drawings['t1:BTC'] = []
  sync(pc, phone)
  assert.deepEqual([seen(pc).lines, seen(phone).lines], [[], []])
})

test('a name the phone changes back to an old value after the import on the PC stays changed back', async () => {
  const pc: Dev = { id: 'pc', kind: 'pc', s: { ...OLD(), names: { BTC: 'x' } } }
  const phone: Dev = { id: 'phone', kind: 'phone', s: structuredClone(pc.s) }
  sync(pc, phone)
  phone.s.names = { BTC: 'n5' }
  sync(pc, phone, true)
  importInto(pc, await backupOf(pc))
  stamp(pc, clock + 100)
  phone.s.names = { BTC: 'x' }
  sync(pc, phone)
  assert.deepEqual([pc.s.names, phone.s.names], [{ BTC: 'x' }, { BTC: 'x' }])
})

// A line at 95 with its alarm, moved to 130 on one device (which arms it again) or only armed again there.
const line = (price: number, armed: number, color?: string) => ({
  drawings: { 't1:BTC': [{ id: 'L', type: 'hline' as const, price, ...(color && { color }) }] },
  alarms: [{ id: 'a', symbol: 'BTC', op: price > 100 ? ('above' as const) : ('below' as const), price, createdAt: armed, line: { key: 't1:BTC', drawing: 'L', part: 'main' } }]
})
const lineOf = (d: Dev) => [d.s.drawings['t1:BTC'], d.s.alarms.map((a) => [a.op, a.price, a.createdAt])]

test('after an import the alarm of a moved line goes with the line that won', async () => {
  for (const target of ['phone', 'pc'] as const)
    for (const older of [false, true]) {
      const pc: Dev = { id: 'pc', kind: 'pc', s: { ...OLD(), ...line(95, 10) } }
      const phone: Dev = { id: 'phone', kind: 'phone', s: structuredClone(pc.s) }
      sync(pc, phone)
      const file = await backupOf(pc)
      if (older) {
        Object.assign(pc.s, line(97, 15))
        sync(pc, phone)
      }
      const [here, other] = target === 'pc' ? [pc, phone] : [phone, pc]
      Object.assign(other.s, line(130, 20))
      stamp(other, clock + 100)
      importInto(here, file)
      sync(pc, phone)
      const want = [line(95, 10).drawings['t1:BTC'], [['below', 95, 10]]]
      assert.deepEqual([lineOf(pc), lineOf(phone)], [want, want], `${target}, older file ${older}`)
    }
})

test('a line alarm armed again where the line stayed keeps the later arming, also if the other device recoloured the line', async () => {
  for (const imported of [false, true]) {
    const pc: Dev = { id: 'pc', kind: 'pc', s: { ...OLD(), ...line(95, 10) } }
    const phone: Dev = { id: 'phone', kind: 'phone', s: structuredClone(pc.s) }
    sync(pc, phone)
    const file = await backupOf(pc)
    phone.s.alarms = line(95, 20).alarms
    if (imported) importInto(pc, file)
    else {
      pc.s.drawings = line(95, 10, '#fff').drawings
      pc.s.alarms = [{ ...line(95, 10).alarms[0], triggeredAt: 12, triggeredPrice: 95 }]
    }
    sync(pc, phone)
    const want = [line(95, 10, imported ? undefined : '#fff').drawings['t1:BTC'], [['below', 95, 20]]]
    assert.deepEqual([lineOf(pc), lineOf(phone)], [want, want], String(imported))
  }
})
