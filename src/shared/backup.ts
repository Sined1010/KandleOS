// The backup file (Settings → Back up data), read by PC and phone alike: store, saved analyses, forecast archive and
// practice account (PC only) and, only with a password, the API keys. A backup may come from someone else, so everything
// read from it is checked here before anything is written. No node modules: the phone uses this too; sealing the keys is
// main/backupFormat.ts.
import type { SavedAnalysis } from '../main/agents'
import type { BookKind } from './analysis/book.ts'
import { t } from './i18n.ts'
import { checkAnalyses } from './savedAnalysis.ts'
import { STORE_VERSION, storeShapeOk } from './storeShape.ts'
import { markImported, unitsOf, unitsOk, type SyncSlice, type SyncState } from './sync.ts'
import { isBackupText, MAX_LIST_BYTES } from './tvList.ts'
import { isObj } from './types.ts'

export const MAX_BACKUP_BYTES = 50 * 1024 * 1024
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
  /** Saved own-analysis runs; each is checked by checkSaved when main imports it. */
  aiAnalyses?: unknown[]
  /** Decision book files by kind as text; checked line by line when main merges them. */
  decisions?: Partial<Record<BookKind, string>>
}

export type Device = 'pc' | 'phone'

export interface BackupSummary {
  appVersion: string
  exportedAt: string
  symbols: number
  analyses: number
  hasKeys: boolean
  from: Device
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
 * exist is hidden and could never be deleted. Charts count only with their ids, so a big chart cannot block restoring
 * a backup (it shows in the chart list and can be deleted there). The steps of migrate (useStore.ts) that make units
 * are followed: a v1 watchlist becomes folders, v3 drawings get a tab.
 */
function syncable(s: Record<string, unknown>, version: number): boolean {
  const list = (k: string): unknown[] => (Array.isArray(s[k]) ? (s[k] as unknown[]) : [])
  const drawings = isObj(s.drawings) ? (version < 4 ? Object.fromEntries(Object.entries(s.drawings).map(([key, l]) => [`t:${key}`, l])) : s.drawings) : {}
  const folders = version < 2 && Array.isArray(s.watchlist) ? [...list('folders'), { id: 'w', symbols: s.watchlist }] : list('folders')
  const charts = list('charts').filter(isObj).map((c) => ({ id: c.id }))
  try {
    const slice = { folders, pinned: list('pinned'), names: isObj(s.names) ? s.names : {}, tabs: list('tabs'), drawings, charts, indicators: {}, alarms: list('alarms').filter(isObj) }
    return unitsOk(unitsOf(slice as unknown as SyncSlice))
  } catch {
    return false
  }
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
  if (isObj(store) && typeof store.version === 'number' && store.version > STORE_VERSION)
    throw new Error(t('Die Sicherung stammt von einer neueren KandleOS-Version.'))
  // A store the app would trip over at every start never gets in.
  if (store !== null && !(isObj(store) && storeShapeOk(store.state, store.version) && syncable(store.state as Record<string, unknown>, store.version as number))) return fail()
  if (!Array.isArray(v.analyses) || v.analyses.length > 10_000) return fail()
  if (v.aiAnalyses !== undefined && (!Array.isArray(v.aiAnalyses) || v.aiAnalyses.length > 10_000)) return fail()
  if (v.decisions !== undefined && !(isObj(v.decisions) && Object.entries(v.decisions).every(([k, x]) => (k === 'live' || k === 'replay' || k === 'test') && typeof x === 'string'))) return fail()
  const keys = v.keys
  if (keys !== null) {
    if (!isObj(keys) || keys.kdf !== 'scrypt' || keys.n !== KDF.n || keys.r !== KDF.r || keys.p !== KDF.p) return fail()
    if (!SEALED_FIELDS.every((f) => typeof keys[f] === 'string' && /^[A-Za-z0-9+/=]{1,200000}$/.test(keys[f] as string))) return fail()
  }
  // An old store (version < 3) still carried the Finnhub key; its migration would write it into the key file
  // without the password. Keys come only from the sealed part.
  let cleanStore = store as Backup['store']
  if (cleanStore) {
    const { finnhubKey: _, sync: _s, ...state } = cleanStore.state
    // A foreign backup could send the next analysis (also one started from the phone) to its own server: only an
    // Ollama or LM Studio on this computer comes along, any other address is entered again by hand.
    const agents = state.agentsConfig
    if (isObj(agents)) {
      const rest = { ...agents }
      for (const key of ['ollamaUrl', 'lmstudioUrl'])
        if (typeof rest[key] === 'string' && !LOCAL_URL.test(rest[key] as string)) delete rest[key]
      state.agentsConfig = rest
    }
    cleanStore = { state, version: cleanStore.version }
  }
  const head = { app: 'KandleOS' as const, format: 1 as const, appVersion: str(v.appVersion, 40) ? v.appVersion : '', exportedAt: str(v.exportedAt, 40) ? v.exportedAt : '', store: cleanStore }
  // The rest lives on the PC only: in a phone file it is foreign and would replace the archive and practice account.
  if (v.from === 'phone') return { ...head, from: 'phone', analyses: [], keys: null }
  return {
    ...head,
    analyses: checkAnalyses(v.analyses),
    keys: keys as SealedKeys | null,
    ...(isObj(v.archive) && typeof v.archive.archive === 'string' && { archive: { archive: v.archive.archive, summary: v.archive.summary } }),
    ...(typeof v.practice === 'string' && { practice: v.practice }),
    ...(v.aiAnalyses !== undefined && { aiAnalyses: v.aiAnalyses }),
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
    from: b.from ?? 'pc'
  }
}

export const backupName = (exportedAt: string): string => `KandleOS-Sicherung-${exportedAt.slice(0, 10)}.json`

/**
 * The phone's backup. Archive, practice account and decision books live on the PC: their fields stay out entirely, for
 * an empty one would replace the PC's.
 */
export function phoneBackup(store: string, appVersion: string, now: Date): string {
  const { state, version } = JSON.parse(store) as { state: Record<string, unknown>; version: number }
  const { sync: _, ...rest } = state
  const b: Backup = { app: 'KandleOS', format: 1, from: 'phone', appVersion, exportedAt: now.toISOString(), store: { state: rest, version }, analyses: [], keys: null }
  return JSON.stringify(b, null, 1)
}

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
