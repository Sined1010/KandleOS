// Export and import of the user's data (Settings → Back up data). The window never picks a path or sees a key:
// main shows the file dialogs, reads the keys itself and only reports a summary back.
import { app, BrowserWindow, dialog, type WebContents } from 'electron'
import { readFile, stat } from 'node:fs/promises'
import { basename } from 'node:path'
import { writeFileAtomic } from './atomicFile'
import { allAnalyses, importAnalysis, readKeys, writeKeys } from './agents'
import { saveAlpacaKeys } from '../data/alpaca'
import { archive } from './archive'
import { analysisRoot, book, importIo } from './analysis'
import { storedRuns } from './analysisFiles'
import type { BookKind } from '../shared/analysis/book'
import { importBackup, type Imported } from './phoneImport'
import { practice } from './practice'
import { keyNames, MIN_PASSWORD, openKeys, sealKeys, type BackupKeys } from './backupFormat'
import { backupName, importedStore, MAX_BACKUP_BYTES, pcBackup, readPicked, summaryOf, takeParts, unreadNotes, type Backup, type BackupSummary, type PickedList } from '../shared/backup'
import { alpacaKeysFromDisk, finnhubKey, keysUnreadable, saveFinnhubKey } from './keys'
import { t } from '../shared/i18n'
import { MAX_LIST_BYTES } from '../shared/tvList'

const KINDS: BookKind[] = ['live', 'replay', 'test']
const FILTERS = [{ name: 'KandleOS', extensions: ['json'] }]
const LIST_NAME = /^kandleos-watchlist-[\d-]{1,20}\.txt$/

function currentKeys(): BackupKeys {
  const keys: BackupKeys = {}
  const finnhub = finnhubKey()
  if (finnhub) keys.finnhub = finnhub
  // From the file, not the copy kept in memory: that one says "none" all session if the keyring was locked at the start.
  const alpaca = alpacaKeysFromDisk()
  if (alpaca) keys.alpaca = alpaca
  const agents = readKeys()
  if (Object.keys(agents).length) keys.agents = agents
  return keys
}

/** Writes a backup file the user picks; resolves to its path, the names of the keys in it, how many runs did not fit and what else is missing, or null if the dialog was cancelled. */
export async function exportBackup(wc: WebContents, store: string | null, opts: unknown): Promise<{ path: string; keys: string[]; left: number; notes: string[] } | null> {
  const { withKeys, password } = (opts ?? {}) as { withKeys?: unknown; password?: unknown }
  if (withKeys === true && (typeof password !== 'string' || password.length < MIN_PASSWORD))
    throw new Error(t('Das Passwort muss mindestens {n} Zeichen haben.', { n: String(MIN_PASSWORD) }))
  if (withKeys === true && keysUnreadable())
    throw new Error(t('Die gespeicherten API-Keys lassen sich gerade nicht lesen (gesperrter Schlüsselbund?). Es wurde keine Datei geschrieben.'))
  const keys = withKeys === true ? currentKeys() : null
  const exportedAt = new Date().toISOString()
  const { runs, whole } = await storedRuns(analysisRoot())
  const reports = await allAnalyses()
  const { text, left, unread, noArchive } = await pcBackup({
    app: 'KandleOS',
    format: 1,
    appVersion: app.getVersion(),
    exportedAt,
    store: store === null ? null : JSON.parse(store),
    analyses: reports.analyses as Backup['analyses'],
    keys: keys && Object.keys(keys).length ? sealKeys(keys, password as string) : null,
    archive: await archive().exportData(),
    practice: await practice().exportData(),
    // The place of the runs in the file.
    aiAnalyses: [],
    decisions: Object.fromEntries(await Promise.all(KINDS.map(async (k) => [k, await book(k).exportData()])))
  }, runs)
  const { canceled, filePath } = await dialog.showSaveDialog(BrowserWindow.fromWebContents(wc)!, {
    title: t('Daten exportieren'),
    defaultPath: backupName(exportedAt),
    filters: FILTERS
  })
  if (canceled || !filePath) return null
  // Over an older backup: a crash or a full disk midway must leave that one whole, not two broken files.
  await writeFileAtomic(filePath, text)
  const notes = [
    ...unreadNotes(unread, whole),
    ...(reports.unread ? [reports.unread === 1 ? t('1 TradingAgents-Bericht ließ sich nicht lesen und fehlt in der Datei.') : t('{n} TradingAgents-Berichte ließen sich nicht lesen und fehlen in der Datei.', { n: reports.unread })] : []),
    ...(reports.whole ? [] : [t('Der Speicher der TradingAgents-Berichte ließ sich nicht ganz lesen; in der Datei können Berichte fehlen.')]),
    ...(noArchive ? [t('Die einzelnen Prognosen aus dem Prognose-Archiv passten nicht mehr in die Datei (Grenze {mb} MB); ihre Bilanz ist enthalten.', { mb: MAX_BACKUP_BYTES / 1024 / 1024 })] : [])
  ]
  return { path: filePath, keys: keyNames(keys ?? {}), left, notes }
}

// The file picked by pickBackup, waiting for the user to confirm (and enter the password) in applyBackup.
let pending: Backup | null = null

/** Writes the watchlist as a text list (the window makes the text) where the user picks; its path, or null if cancelled. */
export async function exportList(wc: WebContents, text: unknown, name: unknown): Promise<string | null> {
  if (typeof text !== 'string' || text.length > MAX_LIST_BYTES || typeof name !== 'string' || !LIST_NAME.test(name)) throw new Error('invalid list')
  const { canceled, filePath } = await dialog.showSaveDialog(BrowserWindow.fromWebContents(wc)!, {
    title: t('Watchlist exportieren'),
    defaultPath: name,
    filters: [{ name: 'Text', extensions: ['txt'] }]
  })
  if (canceled || !filePath) return null
  await writeFileAtomic(filePath, text)
  return filePath
}

/** Lets the user pick a backup or a text list; a backup is checked, what it contains is returned. Null if the dialog was cancelled. */
export async function pickBackup(wc: WebContents): Promise<BackupSummary | PickedList | null> {
  pending = null
  const { canceled, filePaths } = await dialog.showOpenDialog(BrowserWindow.fromWebContents(wc)!, {
    title: t('Daten importieren'),
    filters: [{ name: 'KandleOS, TXT', extensions: ['json', 'txt'] }],
    properties: ['openFile']
  })
  if (canceled || !filePaths[0]) return null
  if ((await stat(filePaths[0])).size > MAX_BACKUP_BYTES) throw new Error(t('Keine gültige KandleOS-Sicherung'))
  const backup = readPicked(await readFile(filePaths[0], 'utf8'), basename(filePaths[0]))
  if ('list' in backup) return backup
  pending = backup
  return summaryOf(backup)
}

/**
 * Applies the picked backup: the store first (index.ts writes it and hands in the current one), then keys (only with the right password; empty
 * skips them), analyses and the archive. Nothing is written if the password is wrong; a store that cannot be written
 * stops it before anything else changed. After it nothing throws: the old page must reload, whatever fails. Returns what did
 * not come in, as importBackup; `failed`: the names of the parts that did not (wholly).
 */
export async function applyBackup(password: unknown, writeStore: (build: (own: string | null) => string) => Promise<void>): Promise<Imported & { failed: string[] }> {
  const backup = pending
  if (!backup) throw new Error(t('Keine Sicherung ausgewählt'))
  const keys = backup.keys && typeof password === 'string' && password ? openKeys(backup.keys, password) : null
  if (backup.store)
    await writeStore((own) => importedStore(backup, own, 'pc')!).catch((e) => {
      console.error('Import:', e)
      throw new Error(t('Es wurde nichts übernommen: Die Daten ließen sich nicht speichern. Bitte versuche es noch einmal.'))
    })
  // Only now: after a full disk the same file can be tried again.
  pending = null
  // A phone's file has none of this up to the runs (parseBackup).
  let own: Imported = { runs: 0, entries: 0 }
  let future = 0
  const failed = await takeParts([
    [t('API-Keys'), async () => keys?.finnhub && saveFinnhubKey(keys.finnhub)],
    [t('API-Keys'), async () => keys?.alpaca && saveAlpacaKeys(keys.alpaca)],
    [t('API-Keys'), async () => keys?.agents && writeKeys({ ...readKeys(true), ...keys.agents })],
    ...backup.analyses.map((a): [string, () => Promise<void>] => [t('TradingAgents-Berichte'), async () => void ((await importAnalysis(a)) || future++)]),
    // A backup with an archive replaces it; one from before the archive leaves the current one alone.
    [t('Prognose-Archiv'), async () => backup.archive && archive().importData(backup.archive)],
    [t('Übungskonto'), async () => backup.practice !== undefined && practice().importData(backup.practice)],
    [`${t('KI-Analysen')}, ${t('Entscheidungs-Buch')}`, async () => (own = await importBackup(backup, importIo()))]
  ])
  return { ...own, runs: own.runs + future, failed: own.book ? [...failed, t('Entscheidungs-Buch')] : failed }
}
