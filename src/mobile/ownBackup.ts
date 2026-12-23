// The phone's own runs and decision book in a backup file, and back. No Capacitor here. Loaded on first use (backup.ts):
// it pulls in the checks of a run.
import { checkImported, type NewAnalysis } from '../main/analysisRun.ts'
import { withoutDevice, type BookData } from '../shared/analysis/book.ts'
import type { Backup, PhoneAi } from '../shared/backup.ts'
import { t } from '../shared/i18n.ts'
import { dataOf, joined, linesOf, type Kind, type Origin } from './ownBook.ts'
import type { OwnStore } from './ownStore.ts'

const KINDS: Kind[] = ['live', 'test']

/** The runs of a file that can be shown. Which phone the PC had one from is only for the PC. */
export const readable = (runs: unknown[] = []): NewAnalysis[] =>
  runs.flatMap((r) => {
    const a = checkImported(r)
    return a ? [withoutDevice(a)] : []
  })

/** What is on this phone, and where each run and entry belongs. An id names one analysis: own as a run or an entry, it is own as both. */
async function look(own: OwnStore) {
  const { ids, whole } = await own.backup.ids()
  const books = { live: await own.backup.texts('live'), test: await own.backup.texts('test') }
  const all: [string, Origin][] = ids.map((r) => [r.id, r.origin])
  for (const { origin, text } of KINDS.flatMap((k) => books[k])) for (const e of (await dataOf(text ?? '')).entries) all.push([e.id, origin])
  // A later line of the map replaces an earlier one.
  const at = new Map([...all.filter(([, o]) => o === 'backup'), ...all.filter(([, o]) => o === 'own')])
  return { ids, whole, at, books, readable: (k: Kind) => books[k].every((b) => b.text !== null) }
}

/** What goes into the phone's file: never the copies of the paired PC. `notes`: what could not be read. */
export async function ownParts(own: OwnStore): Promise<PhoneAi & { notes: string[] }> {
  const here = await look(own)
  const runs: NewAnalysis[] = []
  for (const r of here.ids) {
    const a = await own.backup.read(r)
    if (a) runs.push(a)
  }
  const text = (k: Kind) => here.books[k].map((b) => b.text ?? '').reduce(joined)
  const n = here.ids.length - runs.length
  const notes = [
    n > 0 && (n === 1 ? t('1 Analyse ließ sich nicht lesen und fehlt in der Datei.') : t('{n} Analysen ließen sich nicht lesen und fehlen in der Datei.', { n })),
    !KINDS.every(here.readable) && t('Das Entscheidungs-Buch ließ sich nicht ganz lesen; Einträge fehlen in der Datei.'),
    !here.whole && t('Der Speicher der KI-Analysen ließ sich nicht ganz lesen; in der Datei können Analysen fehlen.')
  ].filter((x) => x !== false)
  return { runs, decisions: { live: text('live'), test: text('test') }, restored: [...here.at].filter(([, o]) => o === 'backup').map(([id]) => id), notes }
}

const only = (b: BookData, of: (id: string) => boolean): BookData => ({
  entries: b.entries.filter((e) => of(e.id)).map(withoutDevice),
  settled: b.settled.filter((s) => of(s.id)).map(withoutDevice),
  // linesOf writes none for these.
  dropped: b.dropped.filter((d) => of(d.id)),
  lessons: Object.fromEntries(Object.entries(b.lessons).filter(([id]) => of(id)))
})

/**
 * Adds the runs (checked by `readable`) and the book of a file; nothing there is overwritten, so doing it again adds
 * nothing. `broken`: runs of the file `readable` refused. Returns what did not come in; a failed write throws.
 */
export async function restoreOwn(own: OwnStore, b: Backup, broken: number): Promise<string[]> {
  const runs = (b.aiAnalyses ?? []) as NewAnalysis[]
  const here = await look(own)
  const restored = new Set(b.restored)
  // What is here stays in its place; a PC file's are all restored.
  const originOf = (id: string): Origin => here.at.get(id) ?? (b.from === 'phone' && !restored.has(id) ? 'own' : 'backup')
  let n = 0
  for (const a of runs) if (!(await own.backup.addRun(a, originOf(a.id)))) n++
  const lines = KINDS.filter((k) => b.decisions?.[k])
  for (const k of lines.filter(here.readable)) {
    const book = await dataOf(b.decisions![k]!)
    for (const o of ['own', 'backup'] as const) await own.backup.addText(k, linesOf(only(book, (id) => originOf(id) === o)), o)
  }
  return [
    broken > 0 && (broken === 1 ? t('1 Analyse in der Datei ist beschädigt und wurde nicht übernommen.') : t('{n} Analysen in der Datei sind beschädigt und wurden nicht übernommen.', { n: broken })),
    n > 0 &&
      (n === 1
        ? t('1 Analyse wurde nicht übernommen: Auf diesem Handy gibt es sie schon, sie lässt sich aber nicht lesen.')
        : t('{n} Analysen wurden nicht übernommen: Auf diesem Handy gibt es sie schon, sie lassen sich aber nicht lesen.', { n })),
    !lines.every(here.readable) && t('Das Entscheidungs-Buch auf diesem Handy lässt sich nicht lesen. Es bleibt, wie es ist; Einträge aus der Datei fehlen darin.')
  ].filter((x) => x !== false)
}
