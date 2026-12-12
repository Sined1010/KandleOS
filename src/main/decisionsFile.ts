// The decision book on disk (userData/decisions/<kind>): book.jsonl, one line per entry, result, give-up and lesson,
// only ever appended to. The book is small, so there is no summary file and no thinning. No electron import, so the
// tests can point it at a temporary folder.
import { appendFile, mkdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { parseBookEntry, parseBookSettlement, type BookData, type BookEntry, type BookKind, type BookSettlement } from '../shared/analysis/book.ts'
import { acceptLesson } from '../shared/analysis/lessons.ts'

type Lesson = { text: string; model: string; writtenAt: number }
type Line =
  | { entry: BookEntry }
  | { settled: string; s: BookSettlement }
  | { dropped: string; h: 5 | 20; manual?: true }
  | ({ lesson: string } & Lesson)

const LESSON_MAX = 800

function parseLine(text: string): Line | null {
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
  if (typeof v.dropped === 'string') return v.h === 5 || v.h === 20 ? { dropped: v.dropped, h: v.h, ...(v.manual === true && { manual: true as const }) } : null
  const { text: t, model, writtenAt } = v
  if (typeof v.lesson === 'string' && typeof t === 'string' && t.length >= 1 && t.length <= LESSON_MAX && typeof model === 'string' && model.length <= 200 && typeof writtenAt === 'number' && Number.isFinite(writtenAt) && writtenAt >= 0)
    return { lesson: v.lesson, text: t, model, writtenAt }
  return null
}

export function createBook(dir: string) {
  const file = join(dir, 'book.jsonl')
  const entries = new Map<string, BookEntry>()
  // Keyed `${id}#${h}`: a settlement or a give-up, whichever came first.
  const results = new Map<string, { s: BookSettlement } | { dropped: true; manual?: true }>()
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

  /** A lesson fits an entry that is there, has its 20-day result settled (not given up) and has no lesson yet. */
  const lessonOk = (id: string) => {
    const r = results.get(`${id}#20`)
    return entries.has(id) && !!r && 's' in r && !lessons.has(id)
  }

  function apply(line: Line): void {
    if ('entry' in line) {
      if (!entries.has(line.entry.id)) entries.set(line.entry.id, line.entry)
    } else if ('settled' in line) {
      if (entries.has(line.settled) && !results.has(`${line.settled}#${line.s.h}`)) results.set(`${line.settled}#${line.s.h}`, { s: line.s })
    } else if ('dropped' in line) {
      if (entries.has(line.dropped) && !results.has(`${line.dropped}#${line.h}`)) results.set(`${line.dropped}#${line.h}`, { dropped: true, ...(line.manual && { manual: true as const }) })
    } else if (lessonOk(line.lesson)) {
      lessons.set(line.lesson, { text: line.text, model: line.model, writtenAt: line.writtenAt })
    }
  }

  async function load(): Promise<void> {
    // Only a missing file is an empty book; a locked or unreadable one fails (and is retried) instead of looking empty.
    const text = await readFile(file, 'utf8').catch((e: NodeJS.ErrnoException) => {
      if (e.code === 'ENOENT') return ''
      throw e
    })
    endsWithNewline = !text || text.endsWith('\n')
    for (const l of text.split('\n')) if (l.trim()) {
      const line = parseLine(l)
      if (line) apply(line)
    }
  }

  async function append(...lines: Line[]): Promise<void> {
    await mkdir(dir, { recursive: true })
    const text = (endsWithNewline ? '' : '\n') + lines.map((l) => JSON.stringify(l) + '\n').join('')
    // A write that fails half way may leave a torn line; the next one then starts on a fresh line (blank lines are skipped).
    endsWithNewline = false
    await appendFile(file, text, 'utf8')
    endsWithNewline = true
    for (const l of lines) apply(l)
  }

  const open = (e: BookEntry, h: 5 | 20) => !results.has(`${e.id}#${h}`)

  return {
    /** Stores a decision; false when it is invalid or its id is already there. */
    add: (v: unknown) =>
      serial(async () => {
        const e = parseBookEntry(v)
        if (!e || entries.has(e.id)) return false
        await append({ entry: e })
        return true
      }),
    /** Entries with a 5- or 20-day result still open, oldest first. */
    due: (symbol?: string) =>
      serial(async () =>
        [...entries.values()]
          .filter((e) => (!symbol || e.symbol === symbol) && (open(e, 5) || open(e, 20)))
          .sort((a, b) => a.baseTime - b.baseTime)
          .map((e) => structuredClone(e))
      ),
    /** Records the result for one horizon, or that it cannot be settled; a second one for the same horizon is ignored. */
    settle: (id: string, h: 5 | 20, r: BookSettlement | 'unsettleable') =>
      serial(async () => {
        const e = entries.get(id)
        if (!e || !open(e, h)) return
        if (r === 'unsettleable') return append({ dropped: id, h })
        const s = parseBookSettlement(r, id)
        if (s && s.h === h) await append({ settled: id, s })
      }),
    /** Gives up every open horizon of an entry by hand; false when the id is unknown or nothing is open. */
    giveUp: (id: string) =>
      serial(async () => {
        const e = entries.get(id)
        const hs = e ? ([5, 20] as const).filter((h) => open(e, h)) : []
        for (const h of hs) await append({ dropped: id, h, manual: true })
        return hs.length > 0
      }),
    /** One lesson per entry, only once its 20-day result is in (not when it was given up). */
    addLesson: (id: string, text: string, model: string, writtenAt: number) =>
      serial(async () => {
        const t = text.trim().slice(0, LESSON_MAX).trim()
        if (!t || !lessonOk(id)) return
        const line = parseLine(JSON.stringify({ lesson: id, text: t, model, writtenAt }))
        if (line) await append(line)
      }),
    /** The file text as it is, for a backup; '' without a file. */
    exportData: () =>
      serial(() =>
        readFile(file, 'utf8').catch((e: NodeJS.ErrnoException) => {
          if (e.code === 'ENOENT') return ''
          throw e
        })
      ),
    /** Takes the new, fitting lines of a backup text (own kind only); nothing there is overwritten. Returns how many were new. */
    merge: (text: string, kind: BookKind) =>
      serial(async () => {
        // Lines taken earlier in this text count for later ones.
        const ids = new Set(entries.keys())
        const res = new Set(results.keys())
        const les = new Set(lessons.keys())
        const s20 = new Set([...results].filter(([k, r]) => k.endsWith('#20') && 's' in r).map(([k]) => k.slice(0, -3)))
        const fresh: Line[] = []
        for (const l of text.split('\n')) {
          const line = l.trim() ? parseLine(l) : null
          if (!line) continue
          if ('entry' in line) {
            if (line.entry.book !== kind || ids.has(line.entry.id)) continue
            ids.add(line.entry.id)
            fresh.push(line)
          } else if ('settled' in line || 'dropped' in line) {
            const id = 'settled' in line ? line.settled : line.dropped
            const key = `${id}#${'settled' in line ? line.s.h : line.h}`
            if (!ids.has(id) || res.has(key)) continue
            res.add(key)
            if ('settled' in line && line.s.h === 20) s20.add(id)
            fresh.push(line)
          } else {
            // The language of a lesson is unknown: either one may accept it.
            const t = acceptLesson(line.text, 'de') ?? acceptLesson(line.text, 'en')
            if (!t || les.has(line.lesson) || !s20.has(line.lesson)) continue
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
          for (const h of [5, 20] as const) {
            const r = results.get(`${e.id}#${h}`)
            if (r && 's' in r) data.settled.push({ ...r.s })
            else if (r) data.dropped.push({ id: e.id, h, ...(r.manual && { manual: true as const }) })
          }
          const l = lessons.get(e.id)
          if (l) data.lessons[e.id] = { ...l }
        }
        return data
      })
  }
}

export type Book = ReturnType<typeof createBook>
