// Sync between PC and phone (Android Abschnitt 2), as pure functions. The store is cut into small units with a stable
// key and a JSON value; each device remembers the units it last agreed on with its partner (the base) and when it
// last changed each unit (stamps). Comparing base, mine and theirs per unit shows who changed what; nothing in the
// store's actions has to know about sync.
import { checkAlarm, type Alarm } from './alarms.ts'
import { settlePairs } from './boxAlarm.ts'
import { checkDrawing } from './drawings.ts'
import { lineMoved, MAX_LINE_ALARMS } from './lineAlarm.ts'
import { isObj, keyId, keySymbol, plainKey, stable, TIMEFRAMES, tooDeep, type Timeframe } from './types.ts'
import type { ChartTab, Drawing, Folder, Indicators } from '../renderer/src/store/useStore.ts'
import type { SavedChart } from '../renderer/src/lib/charts.ts'
import { RANGES } from '../renderer/src/lib/ranges.ts'

export type UnitKey = string
/** Unit key → stable JSON of the unit. */
export type Units = Record<UnitKey, string>
export type Stamps = Record<UnitKey, number>

export interface SyncSlice {
  folders: Folder[]
  pinned: string[]
  names: Record<string, string>
  tabs: ChartTab[]
  drawings: Record<string, Drawing[]>
  charts: SavedChart[]
  indicators: Indicators
  alarms: Alarm[]
}

/**
 * Keys: folder:<id> (name) · entry:<folderId>:<symbol> · order:folders · order:<folderId> · pin:<symbol> · order:pins · name:<symbol> ·
 * tab:<id> · order:tabs · drawing:<tabId>:<symbol>:<id> · chart:<id> · indicators · alarm:<id>.
 * Left out on purpose: whether a folder is collapsed and how far an alarm is checked (both per device).
 */
export function unitsOf(s: SyncSlice): Units {
  const u: Units = {}
  u['order:folders'] = stable(s.folders.map((f) => f.id))
  for (const f of s.folders) {
    u[`folder:${f.id}`] = stable({ name: f.name })
    u[`order:${f.id}`] = stable(f.symbols)
    for (const sym of f.symbols) u[`entry:${f.id}:${sym}`] = '1'
  }
  // One unit per pin, like the folder entries: a pin made on each device survives the merge, the list only orders.
  u['order:pins'] = stable(s.pinned)
  for (const sym of s.pinned) u[`pin:${sym}`] = '1'
  for (const [sym, name] of Object.entries(s.names)) u[`name:${sym}`] = stable(name)
  u['order:tabs'] = stable(s.tabs.map((t) => t.id))
  for (const { id, ...tab } of s.tabs) u[`tab:${id}`] = stable(tab)
  for (const [key, list] of Object.entries(s.drawings)) for (const d of list) u[`drawing:${key}:${d.id}`] = stable(d)
  for (const c of s.charts) u[`chart:${c.id}`] = stable(c)
  u.indicators = stable(s.indicators)
  for (const { checkedUntil: _, ...a } of s.alarms) u[`alarm:${a.id}`] = stable(a)
  return u
}

/** Gives every unit that is new, changed or gone since `prev` the time `now`. */
export function stampChanges(prev: Units, next: Units, stamps: Stamps, now: number): Stamps {
  const out = { ...stamps }
  for (const k of new Set([...Object.keys(prev), ...Object.keys(next)])) if (prev[k] !== next[k]) out[k] = now
  return out
}

const parse = <T>(s: string | undefined, fallback: T): T => {
  try {
    const v = s === undefined ? fallback : JSON.parse(s)
    // Saved with such a unit, the app would run out of stack at every start.
    return tooDeep(v) ? fallback : v
  } catch {
    return fallback
  }
}
/** An id list from the other device; anything but an array counts as empty. */
const list = (s: string | undefined): unknown[] => {
  const v = parse<unknown>(s, [])
  return Array.isArray(v) ? v : []
}

/**
 * Indicator settings from the other device or an older file, laid over `base`: only known fields of the right type,
 * so a version without some indicator cannot remove it here. Numbers stay within the menu's 1–500, and all but the
 * multipliers are whole periods (a period of 14.5 breaks the indicator math).
 */
export function cleanIndicators(base: Indicators, raw: unknown): Indicators {
  if (!isObj(raw)) return base
  const out = structuredClone(base) as unknown as Record<string, Record<string, unknown>>
  for (const [name, cfg] of Object.entries(out)) {
    const r = raw[name]
    if (!isObj(r)) continue
    for (const [field, v] of Object.entries(cfg)) {
      const x = r[field]
      if (typeof v === 'boolean' && typeof x === 'boolean') cfg[field] = x
      else if (typeof v === 'number' && typeof x === 'number' && Number.isFinite(x) && x > 0)
        cfg[field] = Math.min(500, field === 'mult' || field === 'kcMult' ? x : Math.max(1, Math.round(x)))
    }
  }
  return out as unknown as Indicators
}

/** Order lists keep only what exists and append what is missing, so no entry is ever lost or doubled. */
function fixOrder(u: Units, key: string, ids: string[]): void {
  const want = new Set(ids)
  const have = new Set(list(u[key]).filter((id): id is string => str(id) && want.has(id)))
  u[key] = stable([...have, ...ids.filter((id) => !have.has(id))])
}

/**
 * Three-way merge per unit. Only one side changed → that side. Both changed → the later stamp (theirs moved into my
 * clock with `offset`); a delete never beats a change, so nothing disappears silently. Afterwards a child that
 * survived (symbol, drawing) brings back a deleted parent (folder, tab), and order lists are made whole. When each side
 * closed the other's last tab, the closes cancel each other out: an app always has a tab, and the drawings were open.
 */
export function mergeUnits(base: Units, mine: Units, theirs: Units, stampsMine: Stamps, stampsTheirs: Stamps, offset: number): Units {
  const out: Units = {}
  for (const k of new Set([...Object.keys(base), ...Object.keys(mine), ...Object.keys(theirs)])) {
    const b = base[k], m = mine[k], t = theirs[k]
    let v: string | undefined
    if (m === t || t === b) v = m
    else if (m === b) v = t
    else if (m === undefined) v = t
    else if (t === undefined) v = m
    else {
      v = (stampsTheirs[k] ?? 0) + offset > (stampsMine[k] ?? 0) ? t : m
      if (k.startsWith('alarm:')) v = mergeAlarm(v, m, t)
    }
    if (v !== undefined) out[k] = v
  }
  // With the line in different places its alarm goes with the line that won: armed for the other place it would ring at
  // once or miss the line.
  for (const k of Object.keys(out)) {
    if (!k.startsWith('alarm:') || mine[k] === theirs[k] || mine[k] === undefined || theirs[k] === undefined) continue
    const line = parse<Partial<Alarm> | null>(mine[k], null)?.line
    if (!isObj(line)) continue
    const d = `drawing:${line.key}:${line.drawing}`
    const [a, b, won] = [mine[d], theirs[d], out[d]].map((u) => checkDrawing(parse<unknown>(u, null)))
    if (a && b && won && lineMoved(a, b)) out[k] = lineMoved(a, won) ? theirs[k] : mine[k]
  }
  if (!Object.keys(out).some((k) => k.startsWith('tab:') || k.startsWith('drawing:')))
    for (const side of [theirs, mine])
      for (const k of Object.keys(side)) if (/^(tab|drawing):/.test(k) || (k.startsWith('alarm:') && isObj(parse<Partial<Alarm> | null>(side[k], null)?.line))) out[k] ??= side[k]
  return normalize(out, [mine, theirs, base])
}

/**
 * An alarm changed on both sides within the same round (same `createdAt`): the times each side saw are kept, the
 * earliest of each (reached, switched off, entry touched), so a box pair can be decided by its earlier hit afterwards
 * (settlePairs in sliceOf). A reached alarm is never switched off. Different rounds: the later arming wins (a moved
 * box or line was armed again; what the other device saw belongs to the old round, like mergeTriggered).
 */
function mergeAlarm(picked: string, m: string, t: string): string {
  const a = parse<Partial<Alarm> | null>(m, null)
  const b = parse<Partial<Alarm> | null>(t, null)
  if (!isObj(a) || !isObj(b)) return picked
  if (a.createdAt !== b.createdAt) return (b.createdAt ?? 0) > (a.createdAt ?? 0) ? t : m
  const min = (x?: number, y?: number) => (x === undefined ? y : y === undefined ? x : Math.min(x, y))
  const first = [a, b].filter((x) => x.triggeredAt !== undefined).sort((x, y) => x.triggeredAt! - y.triggeredAt!)[0]
  const out = { ...parse<Record<string, unknown>>(picked, {}) }
  delete out.triggeredAt
  delete out.triggeredPrice
  delete out.cancelledAt
  if (first) Object.assign(out, { triggeredAt: first.triggeredAt, triggeredPrice: first.triggeredPrice })
  const cancelled = min(a.cancelledAt, b.cancelledAt)
  if (!first && cancelled !== undefined) out.cancelledAt = cancelled
  const entryAt = min(a.box?.entryAt, b.box?.entryAt)
  if (isObj(out.box) && entryAt !== undefined) out.box = { ...out.box, entryAt }
  return stable(out)
}

/**
 * A surviving child brings back its deleted parent (taken from `sources`); order lists are made whole. A line alarm
 * whose drawing is gone (deleted on one side while the other noted a touch, a tab closed by capTabs) goes too: it would
 * show as armed and never be checked.
 */
function normalize(out: Units, sources: Units[]): Units {
  const restore = (key: string) => {
    if (!out[key]) {
      const v = sources.map((u) => u[key]).find((x) => x !== undefined)
      if (v !== undefined) out[key] = v
    }
  }
  for (const k of Object.keys(out)) {
    if (k.startsWith('alarm:')) {
      const line = parse<Partial<Alarm> | null>(out[k], null)?.line
      if (isObj(line) && out[`drawing:${line.key}:${line.drawing}`] === undefined) delete out[k]
    } else if (k.startsWith('entry:')) restore(`folder:${k.split(':')[1]}`)
    else if (k.startsWith('drawing:')) restore(`tab:${k.split(':')[1]}`)
  }
  const folders = Object.keys(out).filter((k) => k.startsWith('folder:')).map((k) => k.slice(7))
  fixOrder(out, 'order:folders', folders)
  const lists = new Set(['folders', 'tabs', 'pins', ...folders])
  const entries = new Map<string, string[]>(folders.map((f) => [f, []]))
  for (const k of Object.keys(out)) {
    if (k.startsWith('order:') && !lists.has(k.slice(6))) delete out[k]
    if (k.startsWith('entry:')) entries.get(k.slice(6, k.indexOf(':', 6)))?.push(k.slice(k.indexOf(':', 6) + 1))
  }
  for (const [f, symbols] of entries) fixOrder(out, `order:${f}`, symbols)
  fixOrder(out, 'order:tabs', Object.keys(out).filter((k) => k.startsWith('tab:')).map((k) => k.slice(4)))
  // A pin whose symbol is in no folder any more (removed on one side, pinned on the other) goes too: re-adding the
  // symbol later must not bring the pin back.
  const kept = new Set(Object.keys(out).filter((k) => k.startsWith('entry:')).map((k) => k.slice(k.indexOf(':', 6) + 1)))
  for (const k of Object.keys(out)) if (k.startsWith('pin:') && !kept.has(k.slice(4))) delete out[k]
  fixOrder(out, 'order:pins', Object.keys(out).filter((k) => k.startsWith('pin:')).map((k) => k.slice(4)))
  return out
}

/** Names compared without case and outer spaces (folders here, saved charts in lib/charts.ts). */
export const norm = (s: string): string => s.trim().toLocaleLowerCase()
// The start folders carry the language of the install (an older PC has "Krypto", a new phone "Crypto"): one folder.
const SAME_FOLDER: Record<string, string> = { krypto: 'crypto', aktien: 'stocks' }
export const folderName = (s: string) => SAME_FOLDER[norm(s)] ?? norm(s)

// The id follows from tab and symbol, so a retried first sync recognizes the chart it already made. Cut, it still fits a key.
const chartsFromTab = (s: SyncSlice, tab: ChartTab, drawings: Drawing[], name: string): SavedChart[] =>
  splitChart({
    id: `tab-${tab.id.slice(0, 100)}-${tab.symbol}`,
    name,
    symbol: tab.symbol,
    timeframe: tab.timeframe,
    drawings,
    indicators: s.indicators,
    savedAt: Date.now()
  })

/** A chart too big for one unit as several, in order ("name (2)"), so no drawing is lost; none when even an empty one is too big. */
export function splitChart(c: SavedChart): SavedChart[] {
  const parts: Drawing[][] = [[]]
  // Room for the number at the end of id and name.
  const room = MAX_VALUE - stable({ ...c, drawings: [] }).length - 20
  let used = 0
  for (const d of c.drawings) {
    const n = stable(d).length + 1
    if (n > room) continue
    const last = parts[parts.length - 1]
    if (used + n > room || last.length >= MAX_DRAWINGS) {
      parts.push([d])
      used = n
    } else {
      last.push(d)
      used += n
    }
  }
  if (room < 0) return []
  return parts.map((drawings, i) => (i ? { ...c, id: `${c.id.slice(0, 190)}-p${i + 1}`, name: `${c.name} (${i + 1})`, drawings } : { ...c, drawings }))
}

/**
 * Adds a chart under its id, or under a numbered one when that id holds other drawings (same tab, paired again).
 * False when a chart with this id already has every drawing, as after a retried first sync.
 */
function addChart(charts: Map<string, SavedChart>, c: SavedChart): boolean {
  let id = c.id
  for (let n = 2; ; n++) {
    const at = charts.get(id)
    if (!at) break
    const have = new Set(at.drawings.map(stable))
    if (c.drawings.every((d) => have.has(stable(d)))) return false
    id = `${c.id.slice(0, 190)}-${n}`
  }
  charts.set(id, { ...c, id })
  return true
}
// The first chart of an id counts.
function byId(charts: SavedChart[]): Map<string, SavedChart> {
  const at = new Map<string, SavedChart>()
  for (const c of charts) if (!at.has(c.id)) at.set(c.id, c)
  return at
}

/** Drawings of a tab, over all symbols it showed (keys "<tabId>:<symbol>"). */
const drawingsOf = (s: SyncSlice, tabId: string) => Object.entries(s.drawings).filter(([k]) => k.startsWith(`${tabId}:`))

/**
 * The very first sync after pairing, when there is no common base yet: folders meet by id or name and symbols by
 * ticker, names/indicators/tabs come from the PC, the phone's tabs with drawings are kept as saved charts,
 * saved charts and alarms of both are kept (a clashing chart name per symbol gets `clash` appended). The phone's line
 * alarms go with its tabs: their drawings live on in saved charts, which carry no alarms (normalize drops them).
 */
export function firstMerge(pc: SyncSlice, phone: SyncSlice, tabLabel: string, clash: string): { slice: SyncSlice; savedTabs: number } {
  const folders = pc.folders.map((f) => ({ ...f, symbols: [...f.symbols] }))
  const known = [(f: Folder) => f.id, (f: Folder) => norm(f.name), (f: Folder) => folderName(f.name)].map((of) => ({ of, at: new Map<string, Folder>() }))
  // The first folder of a name counts.
  const note = (f: Folder) => known.forEach(({ of, at }) => at.has(of(f)) || at.set(of(f), f))
  folders.forEach(note)
  for (const f of phone.folders) {
    // Same id (synced before, base lost) or same name: one folder, nothing of the phone's is dropped.
    const same = known.map(({ of, at }) => at.get(of(f))).find((x) => x)
    if (same) same.symbols = [...new Set([...same.symbols, ...f.symbols])]
    else {
      folders.push({ ...f, symbols: [...f.symbols] })
      note(folders[folders.length - 1])
    }
  }
  const charts = byId(pc.charts)
  const label = (c: SavedChart): string => `${c.symbol}:${norm(c.name)}`
  const labels = new Set(pc.charts.map(label))
  for (const c of phone.charts) {
    const named = labels.has(label(c)) ? { ...c, name: c.name + clash } : c
    if (addChart(charts, named)) labels.add(label(named))
  }
  const pcAlarms = new Set(pc.alarms.map((a) => a.id))
  let savedTabs = 0
  for (const tab of phone.tabs) {
    // Synced before, tabs carry the same id on both sides: what the PC's tab shows too needs no copy.
    const pcTab = pc.tabs.some((p) => p.id === tab.id)
    for (const [key, list] of drawingsOf(phone, tab.id)) {
      const have = pcTab ? pc.drawings[key]?.map(stable) : undefined
      if (have && list.every((d) => have.includes(stable(d)))) continue
      if (!list.length) continue
      const made = chartsFromTab(phone, { ...tab, symbol: key.slice(tab.id.length + 1) }, list, tabLabel).map((c) => addChart(charts, c))
      if (made.some(Boolean)) savedTabs++
    }
  }
  return {
    slice: {
      folders,
      pinned: [...new Set([...pc.pinned, ...phone.pinned])],
      names: { ...phone.names, ...pc.names },
      tabs: pc.tabs,
      drawings: pc.drawings,
      charts: [...charts.values()],
      indicators: pc.indicators,
      alarms: [...pc.alarms, ...phone.alarms.filter((a) => !pcAlarms.has(a.id))]
    },
    savedTabs
  }
}

/** More tabs than allowed after a merge: the extra ones close; one with drawings is kept as a saved chart first. */
export function capTabs(s: SyncSlice, max: number, label: string): SyncSlice {
  if (s.tabs.length <= max) return s
  const drawings = { ...s.drawings }
  const charts = byId(s.charts)
  for (const tab of s.tabs.slice(max))
    for (const [key, list] of drawingsOf(s, tab.id)) {
      if (list.length) for (const c of chartsFromTab(s, { ...tab, symbol: key.slice(tab.id.length + 1) }, list, label)) addChart(charts, c)
      delete drawings[key]
    }
  return { ...s, tabs: s.tabs.slice(0, max), drawings, charts: [...charts.values()] }
}

const str = (v: unknown): v is string => typeof v === 'string'
/** Keeps `current`'s order for what is still there and appends the rest. */
const inOrder = <T extends { id: string }>(items: T[], current: T[]) => {
  const at = new Map(current.map((c, i) => [c.id, i]))
  const last = current.length
  return [...items].sort((x, y) => (at.get(x.id) ?? last) - (at.get(y.id) ?? last))
}

/** The saved chart if it has every field it is listed and loaded with, else null. */
export const checkChart = (c: unknown): SavedChart | null =>
  isObj(c) && keyId(c.id) && str(c.name) && keySymbol(c.symbol) && TIMEFRAMES.includes(c.timeframe as Timeframe) && Array.isArray(c.drawings) && c.drawings.every(checkDrawing)
    ? (c as unknown as SavedChart)
    : null

/**
 * Units back to a slice. `keep` supplies what is per device (folder collapsed, alarm checked-until) and the order of
 * drawings, charts and alarms. Units that do not parse or lack their essential fields are skipped: they come from
 * the other device and must never break this one.
 */
export function sliceOf(u: Units, keep: SyncSlice): SyncSlice {
  const keys = Object.keys(u)
  const collapsed = new Map(keep.folders.map((k) => [k.id, k.collapsed]))
  const checked = new Map(keep.alarms.map((a) => [a.id, a.checkedUntil]))
  const folders: Folder[] = list(u['order:folders'])
    .filter(str)
    .flatMap((id) => {
      const f = parse<unknown>(u[`folder:${id}`], null)
      if (!isObj(f) || !str(f.name)) return []
      const symbols = list(u[`order:${id}`]).filter((sym): sym is string => str(sym) && plainKey(sym) && u[`entry:${id}:${sym}`] !== undefined)
      return [{ id, name: f.name, symbols, collapsed: collapsed.get(id) ?? false }]
    })
  const pinned = list(u['order:pins']).filter((sym): sym is string => str(sym) && plainKey(sym) && u[`pin:${sym}`] !== undefined)
  const names: Record<string, string> = {}
  for (const k of keys) if (k.startsWith('name:')) {
    const n = parse<unknown>(u[k], null)
    if (str(n)) names[k.slice(5)] = n
  }
  const tabs: ChartTab[] = list(u['order:tabs'])
    .filter(str)
    .flatMap((id) => {
      const t = parse<unknown>(u[`tab:${id}`], null)
      if (!isObj(t) || !keySymbol(t.symbol) || !TIMEFRAMES.includes(t.timeframe as Timeframe)) return []
      // A range preset this version does not know (a newer one from the other device) becomes no preset.
      const range = RANGES.find((r) => r.id === t.range)?.id ?? null
      return [{ ...(t as unknown as Omit<ChartTab, 'id'>), range, id }]
    })
  const drawings: Record<string, Drawing[]> = {}
  for (const k of keys) if (k.startsWith('drawing:')) {
    const d = checkDrawing(parse<unknown>(u[k], null))
    if (!d || !k.endsWith(':' + d.id)) continue
    const key = k.slice(8, k.length - d.id.length - 1)
    ;(drawings[key] ??= []).push(d)
  }
  for (const key of Object.keys(drawings)) drawings[key] = inOrder(drawings[key], keep.drawings[key] ?? [])
  const charts = inOrder(
    keys.filter((k) => k.startsWith('chart:')).flatMap((k) => {
      const c = checkChart(parse<unknown>(u[k], null))
      // The id inside becomes the unit's key again: one that does not fit it made every phone refuse the PC's answer.
      return c && k === `chart:${c.id}` ? [c] : []
    }),
    keep.charts
  )
  const indicators = parse<unknown>(u.indicators, null)
  // Units merge one by one, so a box's target and stop may come from different devices: settlePairs makes them agree.
  const alarms = settlePairs(inOrder(
    keys.filter((k) => k.startsWith('alarm:')).flatMap((k) => {
      const a = checkAlarm(parse<unknown>(u[k], null))
      if (!a || k !== `alarm:${a.id}`) return []
      // The check point stays per device, but never before the (re)arm time: an alarm armed again on the other
      // device must not count the bar that fired it last time.
      const kept = checked.get(a.id)
      const checkedUntil = kept === undefined ? undefined : Math.max(kept, a.createdAt)
      return [{ ...(a as unknown as Alarm), ...(checkedUntil !== undefined && { checkedUntil }) }]
    }),
    keep.alarms
  ))
  return { folders, pinned, names, tabs, drawings, charts, indicators: cleanIndicators(keep.indicators, indicators), alarms }
}

/**
 * Puts a sync result onto the store as it is now: only what changed between the units sent (`from`) and the result
 * (`to`) is applied, so anything done locally meanwhile stays (and goes along with the next sync), also where the
 * other side changed the same unit: the change here is the later one. Alarms go by their rounds, as in the merge.
 */
export function applyUnits(current: SyncSlice, from: Units, to: Units): SyncSlice {
  const u = unitsOf(current)
  for (const k of new Set([...Object.keys(from), ...Object.keys(to)])) {
    if (from[k] === to[k]) continue
    const mine = u[k]
    if (mine !== undefined && mine !== from[k]) {
      if (to[k] !== undefined && k.startsWith('alarm:')) u[k] = mergeAlarm(to[k], mine, to[k])
    } else if (to[k] === undefined) delete u[k]
    else u[k] = to[k]
  }
  return sliceOf(normalize(u, [to, from]), current)
}

/** What each device keeps for sync, in its store. */
export interface SyncState {
  /** When each unit last changed on this device (its own clock). */
  stamps: Stamps
  /** The units the stamps were last taken from. */
  seen: Units
  /**
   * Per partner (PC: device id, phone: PC id): the units both agreed on, newest first, each with an id. The PC keeps
   * the last few, because its answer may never reach the phone; the phone names the one it really has.
   */
  bases: Record<string, Base[]>
}
export interface Base {
  id: string
  units: Units
  /**
   * PC only: what the phone had in its last request on this base, where it differs from `units` (null: gone). If the
   * phone names this base again, that answer got lost, and this is the newer common state: the PC has merged it.
   */
  sent?: { at: number; units: Record<UnitKey, string | null> }
  /** A backup was imported here after this base (markImported): in the next sync what equals it counts as changed too. */
  imported?: true
}
export const emptySync = (): SyncState => ({ stamps: {}, seen: {}, bases: {} })
const importedBases = (bases: SyncState['bases']): SyncState['bases'] =>
  Object.fromEntries(Object.entries(bases).map(([id, list]) => [id, Array.isArray(list) ? list.map((b) => ({ ...b, imported: true as const })) : list]))
/**
 * The device's sync memory for the store an import writes: everything counts as changed now, also an entry that is the
 * same as at the last sync, or the other device's delete or change of it since would win over the import.
 */
export const markImported = (st: SyncState): SyncState => ({
  ...st,
  // No unit is empty: each one gets a new stamp when the page has loaded, and so does each one the import removed.
  seen: Object.fromEntries(Object.keys(st.seen ?? {}).map((k) => [k, ''])),
  bases: importedBases(st.bases ?? {})
})
/** Stamps of units that are gone: never compared again (a delete never beats a change), so they are dropped. */
const stampsOf = (stamps: Stamps, units: Units): Stamps => Object.fromEntries(Object.entries(stamps).filter(([k]) => Object.hasOwn(units, k)))
const KEEP_BASES = 3

/** Chart tabs at most (the store and the sync use the same). */
export const MAX_TABS = 3
const UNIT_KEY =
  /^(indicators|folder:(?!(?:folders|tabs|pins)$)[^:\s]{1,200}|(order|name|tab|chart|alarm|pin):[^:\s]{1,200}|entry:[^:\s]{1,200}:[^:\s]{1,40}|drawing:[^:\s]{1,200}:[^:\s]{1,40}:[^:\s]{1,200})$/
const MAX_UNITS = 100_000
/** One sync request: sealed and in Base64 it must stay below the PC's MAX_BODY (main/link.ts, 8 MB). */
const MAX_SYNC_BYTES = 6_000_000
const MAX_VALUE = 300_000
/** Everything but the saved charts: some 10,000 watchlist entries with their names. */
const MAX_UNIT_BYTES = 4 * 1024 * 1024
/** Drawings an import brings onto one chart; past it the window would hang each time it shows the chart. */
export const MAX_DRAWINGS = 1000
/** In the sync far more (all that one saved chart can hold): two devices that drew much on one chart must not lock each other out. */
const MAX_SYNC_DRAWINGS = 6000
/** Far more than any device sends (MAX_TABS each): every extra one is made into a saved chart. */
const MAX_REQUEST_TABS = 100
/** Alarms in all: each asks for prices and may notify. */
export const MAX_ALARMS = 2000

/**
 * What the units may hold. A device drops units it cannot check (a drawing tool, candle size or alarm field only a
 * newer version knows), and the merge would then delete them on the other device too. So both sides refuse to sync
 * when their formats differ; builds from before this field count as 1. Raise it whenever the checks behind sliceOf
 * (checkDrawing, TIMEFRAMES, RANGES, alarms, tabs, charts) accept something new. Keep the refusal text
 * 'sync-format:<SYNC_FORMAT>': phones read from it which side is older (staleSide).
 */
// 2: pinned watchlist symbols (pin:<symbol>, order:pins); a format-1 device would drop them and unpin everywhere.
// 3: anchored VWAP drawings (avwap) and the squeeze, ADX and volume-profile indicators.
// 4: line alarms (alarm `line`, `expiredAt`, drawing `alarmUntil`); a format-3 device would check them at a fixed price.
//    Also position boxes (drawing `long`/`short`, alarm `box`, `cancelledAt`), added before format 4 was released.
export const SYNC_FORMAT = 4
const formatOf = (v: Record<string, unknown>): number => (typeof v.format === 'number' && Number.isFinite(v.format) ? v.format : 1)

/**
 * Phone: which side needs an update after the PC refused the sync. Refusals name the PC's format ('sync-format:5');
 * PCs up to 1.0.0 refuse without it ('sync-format', or 'bad-request' from 0.7.0, which does not know pin:<symbol>
 * units), and they are all older. null: not a format refusal.
 * shortcut: a same-version PC refusing an oversized request ('bad-request') also reads as 'pc'; tell it apart if that
 * ever happens outside tests.
 */
export function staleSide(error: string, own = SYNC_FORMAT): 'pc' | 'phone' | null {
  const m = /sync-format(?::(\d+))?|bad-request/.exec(error)
  if (!m) return null
  return m[1] !== undefined && Number(m[1]) > own ? 'phone' : 'pc'
}

export interface SyncRequest {
  /** SYNC_FORMAT of the phone. */
  format: number
  units: Units
  stamps: Stamps
  /** Phone clock when sending (ms); gives the clock offset. */
  phoneNow: number
  /** Id of the base the phone holds; null = never synced with this PC (first pairing or after a reinstall). */
  baseId: string | null
  /** A backup was imported on the phone since that base. A PC before 1.2 ignores it. */
  imported?: true
}
/** Phone: the request for one sync; `st` freshly stamped. */
export function syncRequest(units: Units, st: SyncState, pcId: string, now: number): SyncRequest {
  const req: SyncRequest = {
    format: SYNC_FORMAT,
    units,
    stamps: st.stamps,
    phoneNow: now,
    baseId: st.bases[pcId]?.[0]?.id ?? null,
    ...(st.bases[pcId]?.[0]?.imported && { imported: true as const })
  }
  // The PC hangs up on a bigger one, which would look like "PC off" and also hold back the phone's own analyses.
  if (new TextEncoder().encode(JSON.stringify(req)).length > MAX_SYNC_BYTES) throw new Error('sync-too-big')
  return req
}
export interface SyncReply {
  /** SYNC_FORMAT of the PC. */
  format: number
  units: Units
  /** In the PC's clock. */
  stamps: Stamps
  pcNow: number
  /** Id of the new common base. */
  baseId: string
}

export const unitsOk = (v: unknown): v is Units =>
  isObj(v) && Object.keys(v).length <= MAX_UNITS && Object.entries(v).every(([k, x]) => UNIT_KEY.test(k) && str(x) && x.length <= MAX_VALUE)
const byteLength = (v: unknown): number => new TextEncoder().encode(JSON.stringify(v)).length
/** Units a store may hold: every device can read them (unitsOk), and a backup with them comes back in (backup.ts syncable). */
export const storableUnits = (u: Units): boolean => keptLimits(u).every(Boolean)
/** Which limits the units keep, always in the same order. */
function keptLimits(u: Units): boolean[] {
  let alarms = 0
  let lines = 0
  const drawn = new Map<string, number>()
  for (const [k, v] of Object.entries(u)) {
    if (k.startsWith('alarm:')) {
      alarms++
      if (parse<Partial<Alarm> | null>(v, null)?.line !== undefined) lines++
    } else if (k.startsWith('drawing:')) {
      const chart = k.slice(0, k.lastIndexOf(':'))
      drawn.set(chart, (drawn.get(chart) ?? 0) + 1)
    }
  }
  const rest = Object.fromEntries(Object.entries(u).filter(([k]) => !k.startsWith('chart:')))
  return [
    unitsOk(u),
    alarms <= MAX_ALARMS,
    lines <= MAX_LINE_ALARMS,
    [...drawn.values()].every((n) => n <= MAX_SYNC_DRAWINGS),
    byteLength([rest, stampChanges({}, rest, {}, Date.now())]) <= MAX_UNIT_BYTES
  ]
}
/** The order lists are "order:folders", "order:tabs", "order:pins": a folder with such an id would overwrite one, and the next sync delete every folder. */
export const freeFolderIds = <T extends { id?: string }>(folders: T[]): T[] =>
  folders.map((f) => (f.id === 'folders' || f.id === 'tabs' || f.id === 'pins' ? { ...f, id: crypto.randomUUID() } : f))
const stampsOk = (v: unknown): v is Stamps =>
  isObj(v) && Object.keys(v).length <= MAX_UNITS && Object.values(v).every((x) => typeof x === 'number' && Number.isFinite(x))

/** What arrives from the phone, checked like any IPC input before it touches the store. */
export function checkSyncRequest(v: unknown): SyncRequest | null {
  if (!isObj(v) || !unitsOk(v.units) || !stampsOk(v.stamps) || typeof v.phoneNow !== 'number' || !Number.isFinite(v.phoneNow)) return null
  if (Object.keys(v.units).filter((k) => k.startsWith('tab:')).length > MAX_REQUEST_TABS) return null
  const baseId = typeof v.baseId === 'string' && v.baseId.length <= 100 ? v.baseId : null
  return { format: formatOf(v), units: v.units, stamps: v.stamps, phoneNow: v.phoneNow, baseId, ...(v.imported === true && { imported: true as const }) }
}
export function checkSyncReply(v: unknown): SyncReply | null {
  if (!isObj(v) || !unitsOk(v.units) || !stampsOk(v.stamps) || typeof v.pcNow !== 'number' || !Number.isFinite(v.pcNow) || !str(v.baseId)) return null
  return { format: formatOf(v), units: v.units, stamps: v.stamps, pcNow: v.pcNow, baseId: v.baseId }
}

/**
 * The base to merge a request against, and that base as the PC keeps it.
 * After a lost answer the phone still names the old one: an entry it deleted, sent and then got back would look untouched
 * and be deleted again. So what it had sent counts per unit, and where the phone now has something else, only if it
 * changed that unit since: a phone that could not save (full disk) comes back with old data and must not undo on the PC
 * what it had sent.
 * After an import (on the phone: `req.imported`, here: `base.imported`) a unit that is the same as in the base is left
 * out of it: without a base the import stays against a delete, and against a change the later one wins.
 */
function baseFor(base: Base, req: SyncRequest, mine: Units): { units: Units; kept: Base } {
  const theirs = req.units
  const old = Object.fromEntries(Object.entries(base.units).filter(([k, v]) => !(base.imported && mine[k] === v) && !(req.imported && theirs[k] === v)))
  const units = { ...old }
  for (const [k, v] of Object.entries(base.sent?.units ?? {})) {
    const changed = req.stamps[k] > base.sent!.at
    if (theirs[k] !== (v ?? undefined) && !changed) continue
    // Not changed since: the same request again after a lost answer, no second import.
    if (v === null || (base.imported && mine[k] === v) || (req.imported && changed && theirs[k] === v)) delete units[k]
    else units[k] = v
  }
  const sent: Record<UnitKey, string | null> = {}
  for (const k of new Set([...Object.keys(old), ...Object.keys(theirs)])) if (theirs[k] !== old[k]) sent[k] = theirs[k] ?? null
  return { units, kept: { id: base.id, units: old, sent: { at: req.phoneNow, units: sent } } }
}

/**
 * PC side of one sync with a phone: merge against the base the phone names, keep at most three tabs, and answer
 * with the result and its stamps in the PC's clock. Both sides then store the result as their common base.
 * Without a known base (first sync) firstMerge joins both sides
 * and deletes nothing: a unit missing on one side is never read as "deleted" without a base that shows it.
 */
export function answerSync(
  pc: SyncSlice,
  st: SyncState,
  device: string,
  req: SyncRequest,
  now: number,
  labels: { fromPhone: string; clash: string }
): { slice: SyncSlice; sync: SyncState; reply: SyncReply } {
  if (req.format !== SYNC_FORMAT) throw new Error(`sync-format:${SYNC_FORMAT}`)
  const pcUnits = unitsOf(pc)
  const pcStamps = stampChanges(st.seen, pcUnits, st.stamps, now)
  // phone clock + offset = PC clock (the request is a few ms old; that is far below any edit gap that matters).
  const offset = now - req.phoneNow
  const known = Array.isArray(st.bases[device]) ? st.bases[device] : []
  const base = req.baseId === null ? undefined : known.find((b) => b.id === req.baseId)
  const common = base && baseFor(base, req, pcUnits)
  const mergedSlice = common
    ? sliceOf(mergeUnits(common.units, pcUnits, req.units, pcStamps, req.stamps, offset), pc)
    : firstMerge(pc, sliceOf(req.units, pc), labels.fromPhone, labels.clash).slice
  const merged = unitsOf(capTabs(mergedSlice, MAX_TABS, labels.fromPhone))
  const stamps: Stamps = { ...pcStamps }
  // Never ahead of this clock: a phone's stamp could overflow, and no later change here would win against it.
  for (const [k, s] of Object.entries(req.stamps)) if (s + offset > (stamps[k] ?? -Infinity)) stamps[k] = Math.min(now, s + offset)
  for (const k of Object.keys(merged)) stamps[k] ??= now
  const slice = applyUnits(pc, pcUnits, merged)
  const seen = unitsOf(slice)
  // Written again a unit can grow, and lists are completed: stored, too big a result would stop the sync of every phone and
  // spoil the PC's backups. Not 'bad-request': the phone would ask for an update of the PC (staleSide). A PC that was over
  // a limit before goes on as it did with that one. With the stamps and room to spare: the next request of every phone holds
  // both, and what is new there.
  const kept = (u: Units) => [...keptLimits(u), byteLength([u, stampChanges({}, u, {}, now)]) <= MAX_SYNC_BYTES - 500_000]
  const before = kept(pcUnits)
  if ([merged, seen].some((u) => kept(u).some((ok, i) => !ok && before[i]))) throw new Error('sync-result')
  // An import on this phone counts against the other phones as well.
  const others = req.imported ? importedBases(st.bases) : st.bases
  // The base the phone holds stays, however many answers get lost.
  const older = known.filter((b) => b !== base).slice(0, KEEP_BASES - (base ? 2 : 1))
  const baseId = `${now}-${crypto.randomUUID().slice(0, 8)}`
  return {
    slice,
    sync: { stamps: stampsOf(stamps, seen), seen, bases: { ...others, [device]: [{ id: baseId, units: merged }, ...(common ? [common.kept] : []), ...older] } },
    reply: { format: SYNC_FORMAT, units: merged, stamps: stampsOf(stamps, merged), pcNow: now, baseId }
  }
}

/**
 * Phone side: apply the PC's answer to the store as it is now. What changed locally while the request was out is
 * kept and stamped, so it goes along with the next sync.
 */
export function receiveSync(phone: SyncSlice, st: SyncState, pcId: string, sent: Units, reply: SyncReply, now: number): { slice: SyncSlice; sync: SyncState } {
  // An older PC does not check the phone's format; its merge already dropped what it cannot read, so nothing is applied.
  if (reply.format !== SYNC_FORMAT) throw new Error(`sync-format:${reply.format}`)
  const current = unitsOf(phone)
  const offset = reply.pcNow - now
  const stamps: Stamps = {}
  for (const [k, s] of Object.entries(reply.stamps)) stamps[k] = s - offset
  for (const k of new Set([...Object.keys(sent), ...Object.keys(current)])) if (sent[k] !== current[k]) stamps[k] = now
  const slice = applyUnits(phone, sent, reply.units)
  const seen = unitsOf(slice)
  return { slice, sync: { stamps: stampsOf(stamps, seen), seen, bases: { ...st.bases, [pcId]: [{ id: reply.baseId, units: reply.units }] } } }
}
