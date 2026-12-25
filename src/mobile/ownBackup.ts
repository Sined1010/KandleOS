// The phone's own runs and decision book in a backup file, and back. No Capacitor here. Loaded on first use (backup.ts):
// it pulls in the checks of a run.
import { checkImported, type NewAnalysis } from '../main/analysisRun.ts'
import { asOfDay } from '../shared/analysis/asof.ts'
import { withoutDevice, type BookData } from '../shared/analysis/book.ts'
import { overLimits } from '../shared/analysis/phoneRules.ts'
import type { Backup, PhoneAi, StoredRun } from '../shared/backup.ts'
import { t } from '../shared/i18n.ts'
import { dataOf, joined, linesOf, type Kind, type Origin } from './ownBook.ts'
import type { OwnStore } from './ownStore.ts'

const KINDS: Kind[] = ['live', 'test']

// A day of slack for another device's clock. The lists show the newest first and only so many: some runs or entries from
// the future would hide every own one for good.
const DAY_MS = 86_400_000

/** The runs of a file that can be shown. Which phone the PC had one from is only for the PC. */
export const readable = (runs: unknown[] = [], now = Date.now()): NewAnalysis[] => {
  const lastDay = asOfDay(Math.floor((now + DAY_MS) / 1000))
  return runs.flatMap((r) => {
    const a = checkImported(r)
    return a && !overLimits(a) && a.id.slice(0, 10) <= lastDay && !(a.createdAt > now + DAY_MS) ? [withoutDevice(a)] : []
  })
}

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

/** What goes into the phone's file: never the copies of the paired PC. `whole`: false when there may be more runs; `notes`: what of the book could not be read. */
export async function ownParts(own: OwnStore): Promise<PhoneAi & { whole: boolean; notes: string[] }> {
  const here = await look(own)
  // Each is read only when the file is made: together they may be too much for the phone's memory. The id starts with the day and ends with the time.
  const runs = [...here.ids].sort((x, y) => (x.id < y.id ? 1 : -1)).map((r): StoredRun => ({ size: null, text: async () => ((a) => a && JSON.stringify(a))(await own.backup.read(r)) }))
  const text = (k: Kind) => here.books[k].map((b) => b.text ?? '').reduce(joined)
  const notes = KINDS.every(here.readable) ? [] : [t('Das Entscheidungs-Buch ließ sich nicht ganz lesen; Einträge fehlen in der Datei.')]
  return { runs, decisions: { live: text('live'), test: text('test') }, restored: [...here.at].filter(([, o]) => o === 'backup').map(([id]) => id), whole: here.whole, notes }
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
 * nothing. `broken`: runs of the file `readable` refused. `done` hears of each part that is through, with what of it did not come
 * in; a failed write throws. `mine`: the user says the file is from an own phone; else all of it counts as restored and
 * never goes to a PC.
 */
export async function restoreOwn(own: OwnStore, b: Backup, broken: number, done: (part: string, notes: string[]) => void, now = Date.now(), mine = true): Promise<void> {
  const runs = (b.aiAnalyses ?? []) as NewAnalysis[]
  const here = await look(own)
  const restored = new Set(b.restored)
  // What is here stays in its place; a PC file's are all restored.
  const originOf = (id: string): Origin => here.at.get(id) ?? (mine && b.from === 'phone' && !restored.has(id) ? 'own' : 'backup')
  let n = 0
  for (const a of runs) if (!(await own.backup.addRun(a, originOf(a.id)))) n++
  const notes = [
    broken > 0 && (broken === 1 ? t('1 Analyse in der Datei ist beschädigt und wurde nicht übernommen.') : t('{n} Analysen in der Datei sind beschädigt und wurden nicht übernommen.', { n: broken })),
    n > 0 &&
      (n === 1
        ? t('1 Analyse wurde nicht übernommen: Auf diesem Handy gibt es sie schon, sie lässt sich aber nicht lesen.')
        : t('{n} Analysen wurden nicht übernommen: Auf diesem Handy gibt es sie schon, sie lassen sich aber nicht lesen.', { n }))
  ].filter((x) => x !== false)
  done(t('KI-Analysen'), notes)
  const lines = KINDS.filter((k) => b.decisions?.[k])
  let future = 0
  for (const k of lines.filter(here.readable)) {
    const book = await dataOf(b.decisions![k]!)
    const out = new Set(book.entries.filter((e) => e.decidedAt > now + DAY_MS && !here.at.has(e.id)).map((e) => e.id))
    future += out.size
    for (const o of ['own', 'backup'] as const) await own.backup.addText(k, linesOf(only(book, (id) => originOf(id) === o && !out.has(id))), o)
  }
  done(t('Entscheidungs-Buch'), [
    ...(future ? [t('Einträge im Entscheidungs-Buch der Datei mit einem Datum in der Zukunft, nicht übernommen: {n}', { n: future })] : []),
    ...(lines.every(here.readable) ? [] : [t('Das Entscheidungs-Buch auf diesem Handy lässt sich nicht lesen. Es bleibt, wie es ist; Einträge aus der Datei fehlen darin.')])
  ])
}
