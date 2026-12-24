// The decision book without Node: the logic works on a BookIo (a file on the PC, a file on the phone, memory in tests).
import { expectedEnd, horizonsOf, isDevice, isH, parseBookEntry, parseBookSettlement, type BookData, type BookEntry, type BookKind, type BookSettlement, type H } from './book.ts'
import { acceptLesson, lessonHorizonBy } from './lessons.ts'

/** Where the book text lives. `read` gives '' for a missing book and throws on any other error. */
export interface BookIo {
  read(): Promise<string>
  append(text: string): Promise<void>
  /** Puts this text in the place of the whole book, or leaves that as it was. Only the PC's book has it. */
  replace?(text: string): Promise<void>
}

type Lesson = { text: string; model: string; writtenAt: number }
export type Line =
  | { entry: BookEntry }
  | { settled: string; s: BookSettlement }
  | { dropped: string; h: H; manual?: true; device?: string }
  | ({ lesson: string } & Lesson)

const LESSON_MAX = 800

/** A result line counts only for a horizon its entry has: 60 or 120 of an entry without company data is foreign. */
const fits = (e: BookEntry | undefined, h: H): e is BookEntry => !!e && horizonsOf(e).includes(h)

const manualOf = ({ manual, device }: { manual?: unknown; device?: unknown }) => (manual === true ? { manual, ...(isDevice(device) && { device }) } : {})

/** One checked line of a book text; null for anything else. */
export function parseLine(text: string): Line | null {
  let v: Record<string, unknown>
  try {
    v = JSON.parse(text)
  } catch {
    return null
  }
  if (!v || typeof v !== 'object') return null
  if ('entry' in v) {
    const entry = parseBookEntry(v.entry)
    return entry && { entry }
  }
  if (typeof v.settled === 'string') {
    const s = parseBookSettlement(v.s, v.settled)
    return s && { settled: v.settled, s }
  }
  if (typeof v.dropped === 'string') return isH(v.h) ? { dropped: v.dropped, h: v.h, ...manualOf(v) } : null
  const { text: t, model, writtenAt } = v
  if (typeof v.lesson === 'string' && typeof t === 'string' && t.length >= 1 && t.length <= LESSON_MAX && typeof model === 'string' && model.length <= 200 && typeof writtenAt === 'number' && Number.isFinite(writtenAt) && writtenAt >= 0)
    return { lesson: v.lesson, text: t, model, writtenAt }
  return null
}

export function bookOn(io: BookIo) {
  const entries = new Map<string, BookEntry>()
  // Keyed `${id}#${h}`: a settlement or a give-up, whichever came first.
  const results = new Map<string, { s: BookSettlement } | { dropped: true; manual?: true; device?: string }>()
  const lessons = new Map<string, Lesson>()
  let endsWithNewline = true
  let loaded: Promise<void> | null = null
  // One operation at a time, so appends never interleave.
  let queue: Promise<unknown> = Promise.resolve()
  const serial = <T>(fn: () => Promise<T>): Promise<T> => {
    // A failed load is tried again on the next call instead of sticking.
    const run = queue.then(() => (loaded ??= load().catch((e) => ((loaded = null), Promise.reject(e)))).then(fn))
    queue = run.catch(() => {})
    return run
  }

  type Result = typeof results extends Map<string, infer R> ? R : never
  /** The result a lesson on this entry is about (lessonHorizonBy), of those that count. */
  const lessonOn = (e: BookEntry, counts: (r: Result) => boolean = () => true) =>
    lessonHorizonBy(e, (h) => { const r = results.get(`${e.id}#${h}`); return r && counts(r) ? ('s' in r ? 'settled' : 'dropped') : undefined })
  /** A lesson fits an entry that is there, has the result its lesson is about and has no lesson yet. */
  const lessonOk = (id: string) => {
    const e = entries.get(id)
    return !!e && !lessons.has(id) && lessonOn(e) !== null
  }

  function apply(line: Line): void {
    if ('entry' in line) {
      if (!entries.has(line.entry.id)) entries.set(line.entry.id, line.entry)
    } else if ('settled' in line) {
      if (fits(entries.get(line.settled), line.s.h) && !results.has(`${line.settled}#${line.s.h}`)) results.set(`${line.settled}#${line.s.h}`, { s: line.s })
    } else if ('dropped' in line) {
      if (fits(entries.get(line.dropped), line.h) && !results.has(`${line.dropped}#${line.h}`)) results.set(`${line.dropped}#${line.h}`, { dropped: true, ...manualOf(line) })
    } else if (lessonOk(line.lesson)) {
      lessons.set(line.lesson, { text: line.text, model: line.model, writtenAt: line.writtenAt })
    }
  }

  async function load(): Promise<void> {
    const text = await io.read()
    endsWithNewline = !text || text.endsWith('\n')
    for (const l of text.split('\n')) if (l.trim()) {
      const line = parseLine(l)
      if (line) apply(line)
    }
  }

  async function append(...lines: Line[]): Promise<void> {
    const text = (endsWithNewline ? '' : '\n') + lines.map((l) => JSON.stringify(l) + '\n').join('')
    // A write that fails half way may leave a torn line; the next one then starts on a fresh line (blank lines are skipped).
    endsWithNewline = false
    await io.append(text)
    endsWithNewline = true
    for (const l of lines) apply(l)
  }

  const open = (e: BookEntry, h: H) => fits(e, h) && !results.has(`${e.id}#${h}`)

  return {
    /** Stores a decision; false when it is invalid or its id is already there. */
    add: (v: unknown) =>
      serial(async () => {
        const e = parseBookEntry(v)
        if (!e || entries.has(e.id)) return false
        await append({ entry: e })
        return true
      }),
    /** Entries with a result still open, oldest first. */
    due: (symbol?: string) =>
      serial(async () =>
        [...entries.values()]
          .filter((e) => (!symbol || e.symbol === symbol) && horizonsOf(e).some((h) => open(e, h)))
          .sort((a, b) => a.baseTime - b.baseTime)
          .map((e) => structuredClone(e))
      ),
    /** Records the result for one horizon, or that it cannot be settled; a second one, or a horizon the entry lacks, is ignored. */
    settle: (id: string, h: H, r: BookSettlement | 'unsettleable') =>
      serial(async () => {
        const e = entries.get(id)
        if (!e || !open(e, h)) return
        if (r === 'unsettleable') return append({ dropped: id, h })
        const s = parseBookSettlement(r, id)
        if (s && s.h === h) await append({ settled: id, s })
      }),
    /** Gives up the open horizons past their expected end by hand (`now` in Unix seconds), on the PC also for the phone `device`; false when there is none. */
    giveUp: (id: string, now: number, device?: string) =>
      serial(async () => {
        const e = entries.get(id)
        const hs = e ? horizonsOf(e).filter((h) => open(e, h) && now > expectedEnd(e, h)) : []
        for (const h of hs) await append({ dropped: id, h, manual: true, ...(device && { device }) })
        return hs.length > 0
      }),
    /** One lesson per entry, only once its lesson result is in (see lessonHorizonBy). */
    addLesson: (id: string, text: string, model: string, writtenAt: number) =>
      serial(async () => {
        const t = text.trim().slice(0, LESSON_MAX).trim()
        if (!t || !lessonOk(id)) return
        const line = parseLine(JSON.stringify({ lesson: id, text: t, model, writtenAt }))
        if (line) await append(line)
      }),
    /**
     * Removes for good what came from this phone: its entries with their results and lessons, and its results and give-ups at
     * other entries, which are open again, with a lesson about them. Every other line stays letter by letter.
     */
    drop: (device: string) =>
      serial(async () => {
        const ids = new Set([...entries.values()].filter((e) => e.device === device).map((e) => e.id))
        const from = (r: Result) => ('s' in r ? r.s : r).device === device
        if (!ids.size && ![...results.values()].some(from)) return
        const lost = new Set([...lessons.keys()].filter((id) => lessonOn(entries.get(id)!) !== lessonOn(entries.get(id)!, (r) => !from(r))))
        const gone = (l: string) => {
          const line = parseLine(l)
          if (!line) return false
          if ('entry' in line) return line.entry.device === device
          if ('lesson' in line) return ids.has(line.lesson) || lost.has(line.lesson)
          return 'settled' in line ? ids.has(line.settled) || line.s.device === device : ids.has(line.dropped) || line.device === device
        }
        await io.replace!((await io.read()).split('\n').filter((l) => !gone(l)).join('\n'))
        for (const m of [entries, results, lessons]) m.clear()
        loaded = null
      }),
    /** The file text as it is, for a backup; '' without a file. */
    exportData: () =>
      serial(() => io.read()),
    /**
     * Takes the new, fitting lines of a backup text (own kind only); nothing there is overwritten. Returns how many were
     * new. With `now` (Unix seconds, a phone's lines) a give-up by hand counts only past its expected end, as giveUp.
     */
    merge: (text: string, kind: BookKind, now?: number) =>
      serial(async () => {
        // Lines taken earlier in this text count for later ones.
        const ids = new Map(entries)
        const res = new Map([...results].map(([k, r]) => [k, 's' in r ? 'settled' : 'dropped'] as const))
        const les = new Set(lessons.keys())
        const fresh: Line[] = []
        const lessonFits = (id: string) => { const e = ids.get(id); return !!e && lessonHorizonBy(e, (h) => res.get(`${id}#${h}`)) !== null }
        for (const l of text.split('\n')) {
          const line = l.trim() ? parseLine(l) : null
          if (!line) continue
          if ('entry' in line) {
            if (line.entry.book !== kind || ids.has(line.entry.id)) continue
            ids.set(line.entry.id, line.entry)
            fresh.push(line)
          } else if ('settled' in line || 'dropped' in line) {
            const id = 'settled' in line ? line.settled : line.dropped
            const h = 'settled' in line ? line.s.h : line.h
            const key = `${id}#${h}`
            const e = ids.get(id)
            if (!fits(e, h) || res.has(key) || (now !== undefined && 'dropped' in line && line.manual && !(now > expectedEnd(e, h)))) continue
            res.set(key, 'settled' in line ? 'settled' : 'dropped')
            fresh.push(line)
          } else {
            // The language of a lesson is unknown: either one may accept it.
            const t = acceptLesson(line.text, 'de') ?? acceptLesson(line.text, 'en')
            if (!t || les.has(line.lesson) || !lessonFits(line.lesson)) continue
            les.add(line.lesson)
            fresh.push({ ...line, text: t })
          }
        }
        if (fresh.length) await append(...fresh)
        return fresh.length
      }),
    read: (symbol?: string) =>
      serial(async (): Promise<BookData> => {
        const es = [...entries.values()].filter((e) => !symbol || e.symbol === symbol)
        const data: BookData = { entries: es.map((e) => structuredClone(e)), settled: [], dropped: [], lessons: {} }
        for (const e of es) {
          for (const h of horizonsOf(e)) {
            const r = results.get(`${e.id}#${h}`)
            if (r && 's' in r) data.settled.push({ ...r.s })
            else if (r) data.dropped.push({ id: e.id, h, ...manualOf(r) })
          }
          const l = lessons.get(e.id)
          if (l) data.lessons[e.id] = { ...l }
        }
        return data
      })
  }
}

export type PcBook = ReturnType<typeof bookOn>
export type Book = Omit<PcBook, 'drop'>
