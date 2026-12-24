// The phone's decision book: its own lines, lines from a restored PC backup and the last copy of the PC's book, shown as
// one. An entry the PC has counts with the PC's state only. No Capacitor and no node here.
import type { BookData, BookEntry, BookKind, H } from '../shared/analysis/book.ts'
import { horizonsOf, parseBookEntry } from '../shared/analysis/book.ts'
import { bookOn, type Book } from '../shared/analysis/bookStore.ts'
import { consistent } from '../shared/analysis/phoneRules.ts'
import { t } from '../shared/i18n.ts'
import { isObj } from '../shared/types.ts'
import { readJsonFile, readTextFile, writeFileAtomic, type Files } from './storeFile.ts'

export type Kind = 'live' | 'test'
/** `backup`: from a restored PC backup; shown and settled here, never sent to a PC. */
export type Origin = 'own' | 'backup'

/** The paired PC, and which own entries it refused or took (its copy may not show them yet). */
export interface PcSide {
  pcId: string | null
  refused: Set<string>
  taken: Set<string>
  /** On their way, or sent without an answer: it may have them. */
  unsure?: Set<string>
}

export interface OwnBook {
  add(e: BookEntry): Promise<boolean>
  /** Takes the new lines of a book text; how many were new. */
  addText(text: string, origin: Origin): Promise<number>
  view(side: PcSide): Promise<BookData>
  /** The own entries alone, with the kept PC results. */
  own(): Promise<BookData>
  /** The kept PC results, then the own lines. */
  ownText(): Promise<string>
  backupText(): Promise<string>
  /** Keeps a PC's answer as the copy; one that is no book throws and changes nothing. */
  setPc(pcId: string, answer: unknown): Promise<void>
  /** The copy of this PC's book, if there is one. */
  copy(pcId: string): Promise<BookData | null>
  /** Whether there is a copy of this PC's book. */
  hasPc(pcId: string): Promise<boolean>
  /** For one run: `add` only holds the entry, saveRun writes it together with the run. */
  forRun(side: PcSide): { book: Book; held(): BookEntry | null }
  /** `now` in Unix seconds. */
  giveUp(id: string, now: number): Promise<boolean>
  /** An own or restored entry the PC neither has nor took: settling it and giving it up are up to the phone. */
  mine(id: string, side: PcSide): Promise<boolean>
  /** The same, but only an own one the PC surely lacks: the phone pays for no lesson about an entry of a PC backup. */
  paysLesson(id: string, side: PcSide): Promise<boolean>
}

/** The PC's clock may be ahead. */
const DAY_MS = 86_400_000
export const EMPTY: BookData = { entries: [], settled: [], dropped: [], lessons: {} }

export const joined = (a: string, b: string) => (a && !a.endsWith('\n') ? `${a}\n${b}` : a + b)

/** A book as the lines of a book file. */
export const linesOf = (d: BookData): string =>
  [
    ...d.entries.map((entry) => ({ entry })),
    ...d.settled.map((s) => ({ settled: s.id, s })),
    ...d.dropped.map(({ id, h, manual }) => ({ dropped: id, h, ...(manual && { manual }) })),
    ...Object.entries(d.lessons).map(([lesson, l]) => ({ lesson, ...l }))
  ]
    .map((l) => JSON.stringify(l) + '\n')
    .join('')

/** What the checks of a book file leave of a text. */
export const dataOf = (text: string): Promise<BookData> => bookOn({ read: async () => text, append: async () => {} }).read()

/** A PC's answer as a book of this kind: throws when it is none; a broken line in it is left out, the rest counts. */
export async function checkBook(v: unknown, kind: BookKind): Promise<BookData> {
  const b = isObj(v) ? v : {}
  const lines = (x: unknown) => {
    if (!Array.isArray(x)) throw new Error(t('Dein PC hat nicht richtig geantwortet.'))
    return x.filter(isObj)
  }
  const entries = lines(b.entries).filter((e) => e.book === kind)
  return dataOf(linesOf({ entries, settled: lines(b.settled), dropped: lines(b.dropped), lessons: isObj(b.lessons) ? b.lessons : {} } as unknown as BookData))
}

/** One book out of all areas: the PC's state first, then own entries (kept PC results before own ones), then restored ones. */
export function mergeBooks(p: { pc: BookData | null; kept: BookData; own: BookData; backup: BookData; refused: Set<string> }): BookData {
  const out: BookData = { entries: [], settled: [], dropped: [], lessons: {} }
  const seen = new Set<string>()
  const take = (entries: BookEntry[], from: BookData[], leave?: Set<string>, lessons = from) => {
    const settled = from.map((b) => new Map(b.settled.map((s) => [`${s.id}#${s.h}`, s])))
    const dropped = from.map((b) => new Map(b.dropped.map((d) => [`${d.id}#${d.h}`, d])))
    for (const e of entries) {
      if (seen.has(e.id)) continue
      seen.add(e.id)
      if (leave?.has(e.id)) continue
      out.entries.push(e)
      for (const h of horizonsOf(e)) {
        const k = `${e.id}#${h}`
        const i = from.findIndex((_, n) => settled[n].has(k) || dropped[n].has(k))
        if (i < 0) continue
        const s = settled[i].get(k)
        if (s) out.settled.push(s)
        else out.dropped.push(dropped[i].get(k)!)
      }
      const lesson = lessons.find((b) => b.lessons[e.id])?.lessons[e.id]
      if (lesson) out.lessons[e.id] = lesson
    }
  }
  // The phone's own lesson is paid for: it shows until the PC has one.
  if (p.pc) take(p.pc.entries, [p.pc], undefined, [p.pc, p.kept, p.own])
  take(p.own.entries, [p.kept, p.own], p.refused)
  take(p.backup.entries, [p.backup])
  return out
}

/** The files of one book kind. Not queued: the store calls it from inside its queue. */
export function bookFiles(f: Files, kind: Kind, clock: () => number = Date.now) {
  const OWN = `ai/book-${kind}.txt`
  const KEPT = `ai/kept-${kind}.txt`
  const BACKUP = `ai/backup-book-${kind}.txt`
  const PC = `ai/pc/book-${kind}.json`

  const open = (file: string, base?: string): Book => {
    let text = ''
    return bookOn({
      read: async () => {
        const before = base ? await readTextFile(f, base) : ''
        text = await readTextFile(f, file)
        return joined(before, text)
      },
      append: async (t) => {
        await writeFileAtomic(f, file, text + t)
        text += t
      }
    })
  }
  // The own lines are read on top of the kept ones: a lesson of the phone may belong to a result of the PC.
  const openOwn = () => open(OWN, KEPT)
  let own = openOwn()
  const kept = open(KEPT)
  const backup = open(BACKUP)

  const copyOf = async (pcId: string | null): Promise<BookData | null> => {
    const copy = pcId === null ? null : ((await readJsonFile(f, PC)) as { pcId: string; data: BookData } | null)
    return copy && copy.pcId === pcId ? copy.data : null
  }
  const all = async (side: PcSide, symbol?: string) => {
    const pc = await copyOf(side.pcId)
    return {
      pc: pc && symbol ? { ...pc, entries: pc.entries.filter((e) => e.symbol === symbol) } : pc,
      kept: await kept.read(symbol),
      own: await own.read(symbol),
      backup: await backup.read(symbol)
    }
  }
  const files = {
    all,
    copyOf,
    hasPc: async (pcId: string) => (await copyOf(pcId)) !== null,
    view: async (side: PcSide, symbol?: string) => mergeBooks({ ...(await all(side, symbol)), refused: side.pcId === null ? new Set() : side.refused }),
    addText: (text: string, origin: Origin) => (origin === 'own' ? own : backup).merge(text, kind),
    ownData: () => own.read(),
    isOwn: async (id: string): Promise<boolean> => (await own.read()).entries.some((e) => e.id === id),
    /** The book that holds the entry, for its results. */
    holding: async (id: string): Promise<Book> => ((await files.isOwn(id)) ? own : backup),
    due: async (side: PcSide, symbol?: string) => {
      const mine = await files.mine(side)
      const inOwn = await own.due(symbol)
      const ownIds = new Set((await own.read(symbol)).entries.map((e) => e.id))
      return [...inOwn, ...(await backup.due(symbol)).filter((e) => !ownIds.has(e.id))].filter((e) => mine.has(e.id))
    },
    mine: async (side: PcSide): Promise<Set<string>> => {
      const a = await all(side)
      const theirs = new Set([...(a.pc?.entries.map((e) => e.id) ?? []), ...side.taken])
      return new Set([...a.own.entries, ...a.backup.entries].map((e) => e.id).filter((id) => !theirs.has(id)))
    },
    /**
     * Keeps the PC's state of own entries for good: it stays valid without this PC, so its results pass the PC's own check.
     * What a phone reported there may be another's: the own result stands in, or the entry stays open.
     */
    keep: async (pc: BookData) => {
      const here = await own.read()
      const mine = new Map(here.entries.map((e) => [e.id, e]))
      const settled = pc.settled.flatMap((s) => {
        const e = mine.get(s.id)
        if (!e) return []
        if (s.by) return here.settled.filter((x) => x.id === s.id && x.h === s.h)
        return consistent(s, e, clock() + DAY_MS) ? [s] : []
      })
      const dropped = pc.dropped.filter((d) => !d.manual || here.dropped.some((x) => x.id === d.id && x.h === d.h))
      // Results of an entry that is not there are ignored by merge.
      if (await kept.merge(linesOf({ ...pc, settled, dropped, entries: pc.entries.filter((e) => mine.has(e.id)) }), kind)) own = openOwn()
    },
    setPc: async (pcId: string, answer: unknown) => {
      // Before any write: an answer that is no book throws here.
      const pc = await checkBook(answer, kind)
      // Kept first: killed between the two, a result or lesson shown from the copy is never lost by unpairing.
      await files.keep(pc)
      await writeFileAtomic(f, PC, JSON.stringify({ pcId, data: pc }))
    },
    ownText: async () => joined(await readTextFile(f, KEPT), await readTextFile(f, OWN)),
    backupText: () => readTextFile(f, BACKUP),
    /** The phone's lines file by file, in the order of ownText; null for one that cannot be read. */
    texts: async (): Promise<{ origin: Origin; text: string | null }[]> => {
      const text = (file: string) => readTextFile(f, file).catch(() => null)
      return [{ origin: 'own', text: await text(KEPT) }, { origin: 'own', text: await text(OWN) }, { origin: 'backup', text: await text(BACKUP) }]
    }
  }
  return files
}

export function ownBookOn(files: ReturnType<typeof bookFiles>, kind: Kind, serial: <T>(fn: () => Promise<T>) => Promise<T>): OwnBook {
  const addText: OwnBook['addText'] = (text, origin) => serial(() => files.addText(text, origin))
  const giveUp: OwnBook['giveUp'] = (id, now) => serial(async () => (await files.holding(id)).giveUp(id, now))
  const ownText = () => serial(files.ownText)
  return {
    add: async (e) => (await addText(linesOf({ ...EMPTY, entries: [e] }), 'own')) > 0,
    addText,
    view: (side) => serial(() => files.view(side)),
    own: () => serial(files.ownData),
    ownText,
    backupText: () => serial(files.backupText),
    setPc: (pcId, answer) => serial(() => files.setPc(pcId, answer)),
    copy: (pcId) => serial(() => files.copyOf(pcId)),
    hasPc: (pcId) => serial(() => files.hasPc(pcId)),
    forRun: (side) => {
      let held: BookEntry | null = null
      const forMine = (id: string, fn: (b: Book) => Promise<void>) =>
        serial(async () => {
          if ((await files.mine(side)).has(id)) await fn(await files.holding(id))
        })
      const book: Book = {
        add: (v) =>
          serial(async () => {
            const e = parseBookEntry(v)
            if (!e || e.book !== kind || held?.id === e.id) return false
            const a = await files.all(side)
            if ([a.pc, a.own, a.backup].some((b) => b?.entries.some((x) => x.id === e.id))) return false
            held = e
            return true
          }),
        due: (symbol) => serial(() => files.due(side, symbol)),
        settle: (id, h: H, r) => forMine(id, (b) => b.settle(id, h, r)),
        // Kept even when the PC took the entry over meanwhile: it is paid for. The PC's state still hides it while paired.
        addLesson: (id, ...lesson) => serial(async () => (await files.holding(id)).addLesson(id, ...lesson)),
        giveUp,
        exportData: ownText,
        merge: (text) => addText(text, 'own'),
        read: (symbol) => serial(() => files.view(side, symbol))
      }
      return { book, held: () => held }
    },
    giveUp,
    mine: (id, side) => serial(async () => (await files.mine(side)).has(id)),
    paysLesson: (id, side) => serial(async () => !side.unsure?.has(id) && (await files.isOwn(id)) && (await files.mine(side)).has(id))
  }
}
