// Settings → Back up data on the phone: the same file as the PC's (shared/backup.ts), without the API keys. No Capacitor
// here; api.ts hands in the store and the file dialogs (backupFiles.ts).
import type { Api } from '../preload'
import { backupName, importedStore, readPicked, phoneBackup, summaryOf, type Backup } from '../shared/backup.ts'
import { t } from '../shared/i18n.ts'

export interface PhoneBackupDeps {
  /** The store as text; null when it could not be read. */
  store(): string | null
  /** Writes the store; nothing is saved over it until the reload (storeFile.ts createStoreSaver). */
  replace(build: (own: string | null) => string): Promise<void>
  /** Ends a running sync first and starts no new one; the returned function lets them start again (services/syncGate.ts). */
  pauseSync(): Promise<() => void>
  /** False when the user cancelled. */
  saveAs(name: string, text: string, type?: 'text/plain'): Promise<boolean>
  /** The file the user picked; null when cancelled. */
  pickText(): Promise<{ text: string; name: string } | null>
  reload(): void
  version: string
  now(): Date
}

export function createPhoneBackup(d: PhoneBackupDeps): Api['backup'] {
  let picked: Backup | null = null
  return {
    export: async () => {
      const store = d.store()
      if (store === null) throw new Error(t('Gespeicherte Daten gesperrt'))
      const now = d.now()
      const name = backupName(now.toISOString())
      return (await d.saveAs(name, phoneBackup(store, d.version, now))) ? { path: name, keys: [] } : null
    },
    exportList: async (text, name) => ((await d.saveAs(name, text, 'text/plain')) ? name : null),
    pick: async () => {
      picked = null
      const file = await d.pickText()
      if (file === null) return null
      const b = readPicked(file.text, file.name)
      if ('list' in b) return b
      if (!b.store) throw new Error(t('Keine gültige KandleOS-Sicherung'))
      picked = b
      return summaryOf(b)
    },
    apply: async () => {
      const b = picked
      if (!b) throw new Error(t('Keine Sicherung ausgewählt'))
      const resumeSync = await d.pauseSync()
      try {
        await d.replace((own) => importedStore(b, own, 'phone')!)
      } catch (e) {
        resumeSync()
        throw e
      }
      picked = null
      d.reload()
    }
  }
}
