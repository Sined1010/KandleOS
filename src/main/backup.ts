// Export and import of the user's data (Settings → Back up data). The window never picks a path or sees a key:
// main shows the file dialogs, reads the keys itself and only reports a summary back.
import { app, BrowserWindow, dialog, type WebContents } from 'electron'
import { readFile, stat } from 'node:fs/promises'
import { basename } from 'node:path'
import { writeFileAtomic } from './atomicFile'
import { allAnalyses, readKeys, saveAnalysis, writeKeys } from './agents'
import { saveAlpacaKeys } from '../data/alpaca'
import { archive } from './archive'
import { analysisRoot, book } from './analysis'
import { allRuns, saveRunIfNew } from './analysisFiles'
import { checkImported } from './analysisRun'
import type { BookKind } from '../shared/analysis/book'
import { practice } from './practice'
import { keyNames, MIN_PASSWORD, openKeys, sealKeys, type BackupKeys } from './backupFormat'
import { backupName, importedStore, MAX_BACKUP_BYTES, readPicked, summaryOf, type Backup, type BackupSummary, type PickedList } from '../shared/backup'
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

/** Writes a backup file the user picks; resolves to its path and the names of the keys in it, or null if the dialog was cancelled. */
export async function exportBackup(wc: WebContents, store: string | null, opts: unknown): Promise<{ path: string; keys: string[] } | null> {
  const { withKeys, password } = (opts ?? {}) as { withKeys?: unknown; password?: unknown }
  if (withKeys === true && (typeof password !== 'string' || password.length < MIN_PASSWORD))
    throw new Error(t('Das Passwort muss mindestens {n} Zeichen haben.', { n: String(MIN_PASSWORD) }))
  if (withKeys === true && keysUnreadable())
    throw new Error(t('Die gespeicherten API-Keys lassen sich gerade nicht lesen (gesperrter Schlüsselbund?). Es wurde keine Datei geschrieben.'))
  const keys = withKeys === true ? currentKeys() : null
  const backup: Backup = {
    app: 'KandleOS',
    format: 1,
    appVersion: app.getVersion(),
    exportedAt: new Date().toISOString(),
    store: store === null ? null : JSON.parse(store),
    analyses: (await allAnalyses()) as Backup['analyses'],
    keys: keys && Object.keys(keys).length ? sealKeys(keys, password as string) : null,
    archive: await archive().exportData(),
    practice: await practice().exportData(),
    aiAnalyses: await allRuns(analysisRoot()),
    decisions: Object.fromEntries(await Promise.all(KINDS.map(async (k) => [k, await book(k).exportData()])))
  }
  // The archive's raw lines are capped at 20 MB, but saved analyses share the file's limit: if both together are
  // too much, only the summary goes in, so the file can still be imported.
  let json = JSON.stringify(backup, null, 1)
  if (Buffer.byteLength(json) > MAX_BACKUP_BYTES) {
    backup.archive!.archive = ''
    json = JSON.stringify(backup, null, 1)
  }
  // Import refuses bigger files, so a backup that would never load back is not written at all.
  if (Buffer.byteLength(json) > MAX_BACKUP_BYTES) throw new Error(t('Die Sicherung wäre größer als 50 MB (zu viele gespeicherte Analysen).'))
  const { canceled, filePath } = await dialog.showSaveDialog(BrowserWindow.fromWebContents(wc)!, {
    title: t('Daten exportieren'),
    defaultPath: backupName(backup.exportedAt),
    filters: FILTERS
  })
  if (canceled || !filePath) return null
  // Over an older backup: a crash or a full disk midway must leave that one whole, not two broken files.
  await writeFileAtomic(filePath, json)
  return { path: filePath, keys: keyNames(keys ?? {}) }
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
 * stops it before anything else changed.
 */
export async function applyBackup(password: unknown, writeStore: (build: (own: string | null) => string) => Promise<void>): Promise<void> {
  const backup = pending
  if (!backup) throw new Error(t('Keine Sicherung ausgewählt'))
  const keys = backup.keys && typeof password === 'string' && password ? openKeys(backup.keys, password) : null
  if (backup.store) await writeStore((own) => importedStore(backup, own, 'pc')!)
  // Only now: after a full disk the same file can be tried again.
  pending = null
  if (keys?.finnhub) await saveFinnhubKey(keys.finnhub)
  if (keys?.alpaca) await saveAlpacaKeys(keys.alpaca)
  if (keys?.agents) await writeKeys({ ...readKeys(), ...keys.agents })
  for (const a of backup.analyses) await saveAnalysis(a)
  // A backup with an archive replaces it; one from before the archive leaves the current one alone.
  if (backup.archive) await archive().importData(backup.archive)
  if (backup.practice !== undefined) await practice().importData(backup.practice)
  for (const a of backup.aiAnalyses ?? []) {
    const run = checkImported(a)
    if (run) await saveRunIfNew(analysisRoot(), run)
  }
  for (const k of KINDS) if (backup.decisions?.[k]) await book(k).merge(backup.decisions[k], k)
}
