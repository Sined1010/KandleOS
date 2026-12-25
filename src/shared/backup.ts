// The backup file (Settings → Back up data), read by PC and phone alike: store, own-analysis runs and decision book, saved
// analyses, forecast archive and practice account (PC only) and, only with a password, the API keys. A backup may come
// from someone else, so everything read from it is checked here (runs and book lines where they are taken in) before
// anything is written. No node modules: the phone uses this too; sealing the keys is main/backupFormat.ts.
import type { SavedAnalysis } from '../main/agents'
import type { BookKind } from './analysis/book.ts'
import { t } from './i18n.ts'
import { checkAnalyses } from './savedAnalysis.ts'
import { STORE_VERSION, storeShapeOk } from './storeShape.ts'
import { RANGES } from '../renderer/src/lib/ranges.ts'
import { checkDrawing } from './drawings.ts'
import { MAX_LINE_ALARMS } from './lineAlarm.ts'
import { checkChart, freeFolderIds, markImported, MAX_ALARMS, MAX_DRAWINGS, MAX_TABS, splitChart, storableUnits, unitsOf, type SyncSlice, type SyncState } from './sync.ts'
import { isBackupText, MAX_LIST_BYTES } from './tvList.ts'
import { isObj, keySymbol, plainKey, TIMEFRAMES, tooDeep, type Timeframe } from './types.ts'
import type { Drawing } from '../renderer/src/store/useStore.ts'
import type { SavedChart } from '../renderer/src/lib/charts.ts'

export const MAX_BACKUP_BYTES = 50 * 1024 * 1024
/** What the phone writes; it reads up to MAX_BACKUP_BYTES. */
// shortcut: 20 MB on the phone, raise to MAX_BACKUP_BYTES once a big file went through the Capacitor bridge on a real device
export const PHONE_BACKUP_BYTES = 20 * 1024 * 1024
/** Fixed cost of deriving the key: an imported file cannot pick parameters that make it hang. */
export const KDF = { n: 2 ** 15, r: 8, p: 1 } as const

/** Keys encrypted with a password: scrypt derives the AES-256-GCM key, the tag detects a wrong password. */
export interface SealedKeys {
  kdf: 'scrypt'
  n: number
  r: number
  p: number
  salt: string
  iv: string
  tag: string
  data: string
}

export interface Backup {
  app: 'KandleOS'
  format: 1
  /** Set by the phone's export (phoneBackup); missing in every PC file. */
  from?: 'phone'
  appVersion: string
  exportedAt: string
  /** The persisted store as zustand writes it ({ state, version }); null if nothing was saved yet. */
  store: { state: Record<string, unknown>; version: number } | null
  analyses: SavedAnalysis[]
  keys: SealedKeys | null
  /**
   * Forecast archive: its lines as one text and the summary. Missing in older files; its content is checked when
   * main imports it (archiveFile.ts), so here only the shape counts.
   */
  archive?: { archive: string; summary: unknown }
  /** Paper-trading lines as one text; missing in older files, checked line by line when main imports it. */
  practice?: string
  /** Saved own-analysis runs; each is checked by checkImported when main imports it. */
  aiAnalyses?: unknown[]
  /** Decision book files by kind as text; checked line by line when main merges them. */
  decisions?: Partial<Record<BookKind, string>>
  /** Phone file: ids of its runs and entries that came from a PC backup; they never go to a PC. */
  restored?: string[]
  /** Set by parseBackup, never read from a file: drawings beyond what one chart can hold, left out. */
  cut?: number
}

/** The phone's part of the AI analysis (mobile/ownBackup.ts). */
export interface PhoneAi {
  /** The newest first. */
  runs: StoredRun[]
  decisions: Partial<Record<'live' | 'test', string>>
  restored: string[]
}

export type Device = 'pc' | 'phone'

export interface BackupSummary {
  appVersion: string
  exportedAt: string
  symbols: number
  analyses: number
  hasKeys: boolean
  from: Device
  cut?: number
}

/** The picked file is a text list (tvList.ts), not a backup: the window reads it and shows what it would add. */
export interface PickedList {
  list: string
  name: string
}

const LOCAL_URL = /^https?:\/\/(localhost|127\.\d{1,3}\.\d{1,3}\.\d{1,3}|\[::1\])(:\d{1,5})?(\/|$)/i
const str = (v: unknown, max: number): v is string => typeof v === 'string' && v.length <= max
const fail = (): never => {
  throw new Error(t('Keine gültige KandleOS-Sicherung'))
}

const SEALED_FIELDS = ['salt', 'iv', 'tag', 'data'] as const

/**
 * Watchlist and tabs the phone sync can carry. The phone refuses a whole sync answer over one unit it cannot read,
 * so a folder symbol with a space or a name key with ':' would stop every PC → phone sync (audit run-2, 08.12.).
 * Drawings and alarms count in full (the app keeps each small, at most 64 points); a drawing on a tab that does not
 * exist is hidden and could never be deleted. Charts count only with their ids: cleanContent has split the big ones. The steps of migrate (useStore.ts) that make units
 * are followed: a v1 watchlist becomes folders, v3 drawings go to every tab.
 */
function syncable(s: Record<string, unknown>, version: number): boolean {
  const list = (k: string): unknown[] => (Array.isArray(s[k]) ? (s[k] as unknown[]) : [])
  if (list('alarms').length > MAX_ALARMS || list('alarms').filter((a) => isObj(a) && a.line !== undefined).length > MAX_LINE_ALARMS) return false
  const drawings = isObj(s.drawings) ? (version < 4 ? Object.fromEntries(Object.entries(s.drawings).flatMap(([key, l]) => [...(list('tabs').length ? list('tabs') : [0])].slice(0, MAX_TABS).map((x, i) => [`${isObj(x) && typeof x.id === 'string' ? x.id : `t${i}`}:${key}`, l]))) : s.drawings) : {}
  const folders = version < 2 && Array.isArray(s.watchlist) ? [...list('folders'), { id: 'w', symbols: s.watchlist }] : list('folders')
  const charts = list('charts').filter(isObj).map((c) => ({ id: c.id }))
  try {
    const slice = { folders, pinned: list('pinned'), names: isObj(s.names) ? s.names : {}, tabs: list('tabs'), drawings, charts, indicators: {}, alarms: list('alarms').filter(isObj) }
    return storableUnits(unitsOf(slice as unknown as SyncSlice))
  } catch {
    return false
  }
}

/**
 * What the window would trip over at every start goes, by the rules of the sync (sliceOf): drawings and charts without
 * what they are drawn with, unknown candle sizes and ranges, symbols named like a built-in field, tabs and charts with a
 * symbol or id no sync key allows. Dropped one by one, so a user's own file with one odd entry still comes in. A saved
 * chart too big for one sync unit comes in as several. `cut`: drawings left out because one chart has too many.
 */
function cleanContent(s: Record<string, unknown>, version: number): { state: Record<string, unknown>; cut: number } {
  let cut = 0
  const few = (l: unknown): unknown => {
    if (!Array.isArray(l) || l.length <= MAX_DRAWINGS) return l
    cut += l.length - MAX_DRAWINGS
    return l.slice(0, MAX_DRAWINGS)
  }
  const plain = (v: unknown): unknown => (Array.isArray(v) ? v.filter((x) => typeof x !== 'string' || plainKey(x)) : v)
  const drawn = (v: unknown): unknown => (Array.isArray(v) ? v.filter(checkDrawing) : v)
  const view = (o: Record<string, unknown>): Record<string, unknown> => ({
    ...o,
    ...(o.timeframe !== undefined && !TIMEFRAMES.includes(o.timeframe as Timeframe) && { timeframe: '1D' }),
    ...(o.range !== undefined && !RANGES.some((r) => r.id === o.range) && { range: null })
  })
  const out = view(s)
  if (typeof s.symbol === 'string' && !keySymbol(s.symbol)) delete out.symbol
  for (const k of ['watchlist', 'pinned']) if (k in s) out[k] = plain(s[k])
  if (Array.isArray(s.folders)) out.folders = freeFolderIds(s.folders.map((f) => ({ ...f, symbols: plain(f.symbols) })))
  if (Array.isArray(s.tabs)) out.tabs = s.tabs.filter((x) => keySymbol(x.symbol)).map((x) => view({ ...x, timeframe: x.timeframe ?? '1D' }))
  if (Array.isArray(s.alarms)) out.alarms = s.alarms.filter((a) => !isObj(a) || typeof a.symbol !== 'string' || plainKey(a.symbol))
  // Kept under the symbol, since version 4 under tab and symbol.
  const drawnOn = (k: string): unknown => keySymbol(version < 4 ? k : k.slice(k.indexOf(':') + 1))
  if (isObj(s.drawings)) out.drawings = Object.fromEntries(Object.entries(s.drawings).filter(([k]) => drawnOn(k)).map(([k, l]) => [k, few(drawn(l))]))
  if (Array.isArray(s.charts))
    out.charts = s.charts.map((c) => ({ ...c, drawings: drawn(c.drawings) })).filter(checkChart).flatMap((c) => {
      const parts = splitChart(c as unknown as SavedChart)
      cut += (c.drawings as Drawing[]).length - parts.reduce((n, p) => n + p.drawings.length, 0)
      return parts
    })
  return { state: out, cut }
}

/** What the user picked: a checked backup, or the text of a list. */
export function readPicked(text: string, name: string): Backup | PickedList {
  if (isBackupText(text)) return parseBackup(text)
  if (text.length > MAX_LIST_BYTES) throw new Error(t('Die Datei ist weder eine KandleOS-Sicherung noch eine Textliste.'))
  return { list: text, name }
}

/**
 * Parses and checks a backup file. Invalid analyses are dropped; anything else invalid rejects the file. The sync memory
 * of the device that wrote it is left out: importedStore keeps the own one.
 */
export function parseBackup(text: string): Backup {
  let v: unknown
  try {
    v = JSON.parse(text)
  } catch {
    return fail()
  }
  if (!isObj(v) || v.app !== 'KandleOS' || v.format !== 1) return fail()
  const store = v.store
  if (tooDeep(store)) return fail()
  if (isObj(store) && typeof store.version === 'number' && store.version > STORE_VERSION)
    throw new Error(t('Die Sicherung stammt von einer neueren KandleOS-Version.'))
  // A store the app would trip over at every start never gets in.
  if (store !== null && !(isObj(store) && storeShapeOk(store.state, store.version))) return fail()
  const content = store && cleanContent(store.state as Record<string, unknown>, store.version as number)
  if (content && !syncable(content.state, (store as { version: number }).version)) return fail()
  if (!Array.isArray(v.analyses) || v.analyses.length > 10_000) return fail()
  if (v.aiAnalyses !== undefined && (!Array.isArray(v.aiAnalyses) || v.aiAnalyses.length > 10_000)) return fail()
  if (v.decisions !== undefined && !(isObj(v.decisions) && Object.entries(v.decisions).every(([k, x]) => (k === 'live' || k === 'replay' || k === 'test') && typeof x === 'string'))) return fail()
  if (v.restored !== undefined && !(Array.isArray(v.restored) && v.restored.every((x) => typeof x === 'string'))) return fail()
  const keys = v.keys
  if (keys !== null) {
    if (!isObj(keys) || keys.kdf !== 'scrypt' || keys.n !== KDF.n || keys.r !== KDF.r || keys.p !== KDF.p) return fail()
    if (!SEALED_FIELDS.every((f) => typeof keys[f] === 'string' && /^[A-Za-z0-9+/=]{1,200000}$/.test(keys[f] as string))) return fail()
  }
  // An old store (version < 3) still carried the Finnhub key; its migration would write it into the key file
  // without the password. Keys come only from the sealed part.
  let cleanStore: Backup['store'] = null
  if (content) {
    // Fetched rates are only a cache; a foreign one would pass for fetched, and with a future time stay for good.
    const { finnhubKey: _, sync: _s, fxRates: _f, ...state } = content.state
    // A foreign backup could send the next analysis (also one started from the phone) to its own server: only an
    // Ollama or LM Studio on this computer comes along, any other address is entered again by hand.
    const agents = state.agentsConfig
    if (isObj(agents)) {
      const rest = { ...agents }
      for (const key of ['ollamaUrl', 'lmstudioUrl'])
        if (typeof rest[key] === 'string' && !LOCAL_URL.test(rest[key] as string)) delete rest[key]
      state.agentsConfig = rest
    }
    cleanStore = { state, version: (store as { version: number }).version }
  }
  const head = { app: 'KandleOS' as const, format: 1 as const, appVersion: str(v.appVersion, 40) ? v.appVersion : '', exportedAt: str(v.exportedAt, 40) ? v.exportedAt : '', store: cleanStore, ...(content?.cut && { cut: content.cut }) }
  const runs = v.aiAnalyses !== undefined && { aiAnalyses: v.aiAnalyses }
  // The rest lives on the PC only: in a phone file it is foreign and would replace the archive and practice account.
  if (v.from === 'phone') {
    const { replay: _, ...decisions } = (v.decisions ?? {}) as NonNullable<Backup['decisions']>
    return { ...head, from: 'phone', analyses: [], keys: null, ...runs, ...(v.decisions !== undefined && { decisions }), ...(v.restored !== undefined && { restored: v.restored }) }
  }
  return {
    ...head,
    analyses: checkAnalyses(v.analyses),
    keys: keys as SealedKeys | null,
    ...(isObj(v.archive) && typeof v.archive.archive === 'string' && { archive: { archive: v.archive.archive, summary: v.archive.summary } }),
    ...(typeof v.practice === 'string' && { practice: v.practice }),
    ...runs,
    ...(v.decisions !== undefined && { decisions: v.decisions as Backup['decisions'] })
  }
}

export function summaryOf(b: Backup): BackupSummary {
  const folders = b.store?.state.folders as { symbols: string[] }[] | undefined
  return {
    appVersion: b.appVersion,
    exportedAt: b.exportedAt,
    symbols: new Set(folders?.flatMap((f) => f.symbols)).size,
    analyses: b.analyses.length + (b.aiAnalyses?.length ?? 0),
    hasKeys: b.keys !== null,
    from: b.from ?? 'pc',
    ...(b.cut && { cut: b.cut })
  }
}

export const backupName = (exportedAt: string): string => `KandleOS-Sicherung-${exportedAt.slice(0, 10)}.json`

const bytes = (s: string): number => new TextEncoder().encode(s).length

/** A run on disk. `size`: the bytes of its file; null when only reading it tells. `text`: its JSON; null when it cannot be read. */
export interface StoredRun {
  size: number | null
  text(): Promise<string | null>
}

/**
 * The PC's file; `left`: runs that did not fit, `unread`: those that could not be read, `noArchive`: the raw archive did not fit. Over `max` bytes the
 * raw archive goes first (its summary stays), then the last of `runs` (analysisFiles.ts storedRuns). Reads them one by one, and none that cannot fit:
 * together they may be 500 MB. Of those without a size the first that does not fit is the last one read.
 */
export async function pcBackup(b: Backup, runs: StoredRun[], max = MAX_BACKUP_BYTES): Promise<{ text: string; left: number; unread: number; noArchive: boolean }> {
  const read = new Map<StoredRun, string | null>()
  /** Null: it does not all fit, and `whole` asks for all. */
  const build = async (from: Backup, whole: boolean): Promise<{ text: string; left: number; unread: number } | null> => {
    // Each part becomes text once, the runs apart from the rest.
    const parts = Object.entries({ ...from, aiAnalyses: [] }).flatMap(([k, v]) => (v === undefined ? [] : [{ k, json: JSON.stringify(v) }]))
    const base = 1 + parts.reduce((n, p) => n + bytes(p.k) + bytes(p.json) + 4, 0)
    // Import refuses bigger files, so a backup that would never load back is not written at all.
    const tooBig = base > MAX_BACKUP_BYTES
    let room = max - base
    const kept: string[] = []
    let left = 0
    let unread = 0
    let full = false
    for (const r of runs) {
      if (whole && (left || tooBig)) return null
      // Read now or in the round before; the app writes a run as this same JSON, so its size on disk counts.
      const text = full || (r.size ?? 0) + 1 > room ? undefined : read.has(r) ? read.get(r)! : await r.text()
      if (text === null) {
        unread++
        continue
      }
      const n = text === undefined ? Infinity : bytes(text) + 1
      if (n > room) {
        left++
        full ||= r.size === null
      } else {
        read.set(r, text!)
        room -= n
        kept.push(text!)
      }
    }
    if (whole && (left || tooBig)) return null
    if (tooBig) throw new Error(t('Die Sicherung wäre größer als 50 MB (zu viele gespeicherte Analysen).'))
    return { text: `{${parts.map((p) => `"${p.k}":${p.k === 'aiAnalyses' ? `[${kept.join(',')}]` : p.json}`).join(',')}}`, left, unread }
  }
  const all = await build(b, !!b.archive?.archive)
  if (all) return { ...all, noArchive: false }
  return { ...(await build({ ...b, archive: { ...b.archive!, archive: '' } }, false))!, noArchive: true }
}

/**
 * The phone's backup; `left`, `unread`: as pcBackup. Archive and practice account live on the PC: their fields
 * stay out entirely, for an empty one would replace the PC's.
 */
export function phoneBackup(store: string, appVersion: string, now: Date, ai: PhoneAi): ReturnType<typeof pcBackup> {
  const { state, version } = JSON.parse(store) as { state: Record<string, unknown>; version: number }
  const { sync: _, finnhubKey: _k, ...rest } = state
  const b: Backup = {
    app: 'KandleOS', format: 1, from: 'phone', appVersion, exportedAt: now.toISOString(), store: { state: rest, version }, analyses: [], keys: null,
    decisions: ai.decisions, restored: ai.restored
  }
  return pcBackup(b, ai.runs, PHONE_BACKUP_BYTES)
}

/** What a backup lacks because it could not be read: `runs` of them, and more if not the `whole` storage could be read. */
export const unreadNotes = (runs: number, whole: boolean): string[] => [
  ...(runs ? [runs === 1 ? t('1 Analyse ließ sich nicht lesen und fehlt in der Datei.') : t('{n} Analysen ließen sich nicht lesen und fehlen in der Datei.', { n: runs })] : []),
  ...(whole ? [] : [t('Der Speicher der KI-Analysen ließ sich nicht ganz lesen; in der Datei können Analysen fehlen.')])
]

/** Takes the parts of a file one after another; one that fails holds up none of the others. Returns the names of those that failed. */
export async function takeParts(parts: [name: string, take: () => Promise<unknown>][]): Promise<string[]> {
  const failed = new Set<string>()
  for (const [name, take] of parts)
    try {
      await take()
    } catch (e) {
      console.error('Import:', e)
      failed.add(name)
    }
  return [...failed]
}

/** After an import that did not get through: the parts that may be missing (`rest`: whether anything else came in) and what helps. */
export const againNote = (parts: string[], rest = true): string =>
  [
    parts.length > 0 && t('Nicht oder nicht ganz übernommen: {parts}.', { parts: parts.join(', ') }),
    rest && t('Alles andere aus der Datei ist übernommen.'),
    t('Bitte spiele die Datei noch einmal ein; doppelt kommt dabei nichts herein.')
  ]
    .filter(Boolean)
    .join(' ')

// What goes between PC and phone: the parts the sync carries (SyncSlice) and the open tab, no settings of the device.
// `watchlist` is the flat list of version 1.
const CONTENT = ['folders', 'pinned', 'names', 'tabs', 'activeTab', 'symbol', 'timeframe', 'range', 'drawings', 'charts', 'indicators', 'alarms', 'watchlist']

function ownState(text: string | null): Record<string, unknown> {
  try {
    const v: unknown = JSON.parse(text ?? 'null')
    return isObj(v) && storeShapeOk(v.state, v.version) ? (v.state as Record<string, unknown>) : {}
  } catch {
    return {}
  }
}

/**
 * The store to write for an import, or null when the file has none. From the other kind of device only the content comes
 * in. The device keeps its own sync memory: against it the import counts as a change made now, so the next sync carries
 * it over; with the file's memory (or none) the sync would join the old and the new state instead.
 */
export function importedStore(b: Backup, own: string | null, on: Device): string | null {
  if (!b.store) return null
  const mine = ownState(own)
  const file = b.store.state
  const state =
    (b.from ?? 'pc') === on
      ? { ...file }
      : {
          ...Object.fromEntries(Object.entries(mine).filter(([k]) => !CONTENT.includes(k))),
          ...Object.fromEntries(Object.entries(file).filter(([k]) => CONTENT.includes(k)))
        }
  // On the phone the stock source comes from the paired PC or the start window, never from a file.
  for (const k of on === 'phone' ? ['sync', 'stockSource', 'yahooExtra'] : ['sync']) {
    if (Object.hasOwn(mine, k)) state[k] = mine[k]
    else delete state[k]
  }
  if (isObj(state.sync)) state.sync = markImported(state.sync as unknown as SyncState)
  // The file's version, so migrate converts old content. shortcut: an older file (version < 8) also switches
  // the own forecast view from line to candles once.
  return JSON.stringify({ state, version: b.store.version })
}
