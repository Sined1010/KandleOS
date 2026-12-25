// Settings → Back up data on the phone: the same file as the PC's (shared/backup.ts), without the API keys. No Capacitor
// here; api.ts hands in the store, the own analyses and the file dialogs (backupFiles.ts).
import type { Api } from '../preload'
import { againNote, backupName, importedStore, readPicked, phoneBackup, summaryOf, unreadNotes, type Backup } from '../shared/backup.ts'
import { t } from '../shared/i18n.ts'
import type { OwnStore } from './ownStore.ts'

const ownBackup = () => import('./ownBackup.ts')

export interface PhoneBackupDeps {
  /** The store as text; null when it could not be read. */
  store(): string | null
  /** The phone's runs and decision book. */
  own(): Promise<OwnStore>
  /** Keeps own analyses from starting until the returned function is called; null while one runs (ownRun.ts holdRuns). */
  holdRuns(): Promise<(() => void) | null>
  /** Whether a phone's file with analyses is from the user's own phone. */
  ownFile(): Promise<boolean | null>
  /** Shows what did not come in; resolves once it was read. */
  notice(text: string): Promise<unknown>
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
  let picked: { b: Backup; broken: number } | null = null
  return {
    export: async () => {
      const store = d.store()
      if (store === null) throw new Error(t('Gespeicherte Daten gesperrt'))
      const now = d.now()
      const name = backupName(now.toISOString())
      const { whole, notes, ...ai } = await (await ownBackup()).ownParts(await d.own())
      const { text, left, unread } = await phoneBackup(store, d.version, now, ai)
      return (await d.saveAs(name, text)) ? { path: name, keys: [], left, notes: [...unreadNotes(unread, whole), ...notes] } : null
    },
    exportList: async (text, name) => ((await d.saveAs(name, text, 'text/plain')) ? name : null),
    pick: async () => {
      picked = null
      const file = await d.pickText()
      if (file === null) return null
      const b = readPicked(file.text, file.name)
      if ('list' in b) return b
      if (!b.store) throw new Error(t('Keine gültige KandleOS-Sicherung'))
      const runs = (await ownBackup()).readable(b.aiAnalyses, d.now().getTime())
      picked = { b: { ...b, aiAnalyses: runs }, broken: (b.aiAnalyses?.length ?? 0) - runs.length }
      // Only what comes in here: a PC file's TradingAgents reports do not.
      return { ...summaryOf(b), analyses: runs.length }
    },
    apply: async () => {
      if (!picked) throw new Error(t('Keine Sicherung ausgewählt'))
      const { b, broken } = picked
      const mine = b.from !== 'phone' || !(b.aiAnalyses?.length || b.decisions?.live || b.decisions?.test) || (await d.ownFile())
      // Left without an answer is no "no": that would keep the runs from the PC for good.
      if (mine === null) throw new Error(t('Abgebrochen, es wurde nichts eingespielt.'))
      // The reload would end a run that is already paid for.
      const releaseRuns = await d.holdRuns()
      if (!releaseRuns) throw new Error(t('Auf diesem Handy läuft gerade eine Analyse. Der Import würde sie abbrechen; warte, bis sie fertig ist.'))
      let resumeSync = () => {}
      const notes: string[] = []
      const store = t('Watchlist und Charts')
      const all = [...(b.aiAnalyses?.length ? [t('KI-Analysen')] : []), ...(b.decisions?.live || b.decisions?.test ? [t('Entscheidungs-Buch')] : []), store]
      const missing = new Set(all)
      try {
        resumeSync = await d.pauseSync()
        // Before the store: if it fails here or there, the same file can be imported again and only adds what is missing.
        await (await ownBackup()).restoreOwn(await d.own(), b, broken, (part, left) => {
          missing.delete(part)
          notes.push(...left)
        }, d.now().getTime(), mine)
        await d.replace((own) => importedStore(b, own, 'phone')!)
      } catch (e) {
        resumeSync()
        releaseRuns()
        // Its own text is the system's, with the path of a file.
        console.error('Import:', e)
        throw new Error([...notes, againNote([...missing], missing.size < all.length)].join(' '))
      }
      picked = null
      if (notes.length) await d.notice(notes.join(' '))
      d.reload()
    }
  }
}
