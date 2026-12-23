// What the phone keeps when it analyses on its own, for good: one file per run, its book (ownBook.ts), copies of what
// the PC showed, and which PC got what. Sending is copying: nothing leaves here. No Capacitor and no node; everything
// runs in one queue.
import { checkImported, checkSaved, SOURCE_ID_RE, type NewAnalysis } from '../main/analysisRun.ts'
import type { BookEntry, H } from '../shared/analysis/book.ts'
import { lessonTries } from '../shared/analysis/lessons.ts'
import { isObj, symbolFolder } from '../shared/types.ts'
import { bookFiles, dataOf, EMPTY, linesOf, ownBookOn, type Kind, type Origin, type OwnBook, type PcSide } from './ownBook.ts'
import { readJsonFile, readTextFile, writeFileAtomic, type Files } from './storeFile.ts'

export type { Kind, Origin } from './ownBook.ts'
/**
 * The PC's answer to an id, or how often it was sent without one (0: on its way); `app`: the PC's version, `at`: when (ms, its
 * clock). `h`: the results and give-ups by hand that went with an entry it has; `silent` there: later ones without an answer.
 */
export type Mark = { ok: true; h?: H[]; silent?: number; app?: string; at?: number } | { why: string; app: string; at: number } | { silent: number; app: string; at: number }
export type Sent = Record<string, Mark>

export const LIST_MAX = 20
const KINDS: Kind[] = ['live', 'test']
const ORIGINS: Origin[] = ['own', 'backup']
const DIR: Record<Origin, string> = { own: 'ai/runs', backup: 'ai/restored' }
const PENDING = 'ai/pending.json'
const SENT = 'ai/sent.json'
const ASKED = 'ai/asked.json'
const TRIES = 'ai/lesson-tries.json'
/** Written and deleted again before a paid run: room for the run, its temp file and its book line. Nothing reads it. */
const TRIAL = 'ai/trial.txt'
const TRIAL_BYTES = 512 * 1024
const PC_RUNS = 'ai/pc/runs'
const FORGET_MS = 86_400_000

/** A run on its way into its file and the book. */
interface Marker {
  key: string
  id: string
  line: BookEntry | null
  origin: Origin
}

/** Same rule as the PC's runDir: a folder run has its own key, every other run the first symbol. */
export const keyOf = (a: NewAnalysis): string => (a.folderId ? `_folder-${a.folderId}` : symbolFolder(a.symbols[0]))

const runFile = (origin: Origin, key: string, id: string) => `${DIR[origin]}/${key}/${id}.json`
const checked = (v: unknown, check = checkSaved): NewAnalysis[] => (Array.isArray(v) ? v.map((x) => check(x)).filter((a): a is NewAnalysis => a !== null) : [])

// One instance for the whole app: the queue is per instance.
export function createOwnStore(f: Files, clock: () => number = Date.now) {
  const books = { live: bookFiles(f, 'live', clock), test: bookFiles(f, 'test', clock) }
  const json = (path: string) => readJsonFile(f, path)
  const write = (path: string, v: unknown) => writeFileAtomic(f, path, JSON.stringify(v))
  // The temp file too: it would stand in for the file. Deleting a missing file fails, so errors do not count here.
  const drop = async (path: string) => {
    for (const p of [path, path + '.tmp']) await f.remove(p).catch(() => {})
  }

  let ready: Promise<void> | null = null
  let queue: Promise<unknown> = Promise.resolve()
  // A failed start is tried again on the next call instead of sticking.
  const begin = () => (ready ??= start().catch((e) => ((ready = null), Promise.reject(e))))
  const after = <T>(before: () => Promise<void>, fn: () => Promise<T>): Promise<T> => {
    const run = queue.then(before).then(fn)
    queue = run.catch(() => {})
    return run
  }
  const serial = <T>(fn: () => Promise<T>): Promise<T> => after(begin, fn)
  /** Also when the start fails (a marker or an old file that cannot be read): it must not lock the backup for good. */
  const lenient = <T>(fn: () => Promise<T>): Promise<T> => after(() => begin().catch(() => {}), fn)
  const start = async () => {
    await takeOver()
    await recover()
  }

  /** Brings a run and its book line to the same state: both there, or neither. */
  async function finish(m: Marker): Promise<void> {
    const path = runFile(m.origin, m.key, m.id)
    if ((await f.read(path)) === null) {
      // Never written: no line either. Killed (or refused) between write and rename: the finished temp file is the paid run.
      if ((await json(path)) === null) return
      await f.rename(path + '.tmp', path)
    }
    // A replay line cannot come from here; it would have no book.
    if (m.line && m.line.book !== 'replay') await books[m.line.book].addText(linesOf({ ...EMPTY, entries: [m.line] }), m.origin)
  }

  /** Finishes what a kill or a full disk left behind; gives the markers that still cannot be finished. */
  async function recover(): Promise<Marker[]> {
    const v = await json(PENDING)
    if (!Array.isArray(v)) return []
    const left: Marker[] = []
    for (const m of v as Marker[]) await finish(m).catch(() => void left.push(m))
    if (!left.length) await drop(PENDING)
    return left
  }

  /** Once: the files of the debug builds before 1.2 (an outbox, lists per value, the PC's book as text), then removes them. */
  async function takeOver(): Promise<void> {
    const lists = new Set((await f.list(DIR.own)).map((n) => n.replace(/\.tmp$/, '')).filter((n) => n.endsWith('.json')))
    const box = (await json('ai/outbox.json')) as { runs?: unknown; books?: Partial<Record<Kind, unknown>> } | null
    const runs = checked(box?.runs)
    const done = box ? ['ai/outbox.json'] : []
    for (const n of lists) {
      const v = await json(`${DIR.own}/${n}`)
      // A broken list stays where it is.
      if (v === null) continue
      runs.push(...checked(v))
      done.push(`${DIR.own}/${n}`)
    }
    for (const a of runs) {
      const path = runFile('own', keyOf(a), a.id)
      if ((await f.read(path)) === null) await write(path, a)
    }
    const ids = new Set(runs.map((a) => a.id))
    for (const k of KINDS) {
      const waiting = box?.books?.[k]
      const copy = await readTextFile(f, `ai/pc-book-${k}.txt`)
      // Without old files the book stays unread: one that cannot be read must not keep a paid run from being saved.
      if (!copy && !waiting) continue
      // Lines already sent are in the PC's book only: those of own runs come back, with the PC's results. Entries first,
      // or a waiting give-up of one of them would name nothing.
      const pc = await dataOf(copy)
      await books[k].addText(linesOf({ ...EMPTY, entries: pc.entries.filter((e) => ids.has(e.id)) }) + (typeof waiting === 'string' ? waiting : ''), 'own')
      await books[k].keep(pc)
      if (copy) done.push(`ai/pc-book-${k}.txt`)
    }
    for (const p of done) await drop(p)
  }

  /** The run files of one key, from their names only. */
  const idsIn = async (origin: Origin, key: string) =>
    (await f.list(`${DIR[origin]}/${key}`)).filter((n) => n.endsWith('.json')).map((n) => n.slice(0, -5)).filter((id) => SOURCE_ID_RE.test(id))
  /** Every run by its file name; `failed` gets the error of a folder that cannot be listed. */
  async function allIds(failed: (e: unknown) => void): Promise<{ key: string; id: string; origin: Origin }[]> {
    const none = (e: unknown): string[] => (failed(e), [])
    const out: { key: string; id: string; origin: Origin }[] = []
    for (const origin of ORIGINS)
      for (const key of (await f.list(DIR[origin]).catch(none)).filter((n) => !/\.(json|tmp)$/.test(n)))
        for (const id of await idsIn(origin, key).catch(none)) out.push({ key, id, origin })
    return out
  }
  async function readRun(key: string, id: string): Promise<NewAnalysis | null> {
    for (const o of ORIGINS) {
      const a = checkSaved(await json(runFile(o, key, id)))
      if (a) return a
    }
    return null
  }

  /** The copy of this PC's runs; another PC's counts as none. */
  async function pcRuns(pcId: string | null, key: string): Promise<NewAnalysis[]> {
    const v = (await json(`${PC_RUNS}/${key}.json`)) as { pcId?: unknown; runs?: unknown } | null
    return v && v.pcId === pcId ? checked(v.runs, checkImported) : []
  }

  const readAsked = async (): Promise<string[]> => {
    // Only a note: one that cannot be read shows the hint again.
    const v = await json(ASKED).catch(() => null)
    return Array.isArray(v) ? v.filter((p) => typeof p === 'string') : []
  }

  type SentFile = Record<string, { runs?: Sent; entries?: Sent; forgot?: number } | undefined>
  const readSent = async () => ((await json(SENT)) ?? {}) as SentFile

  /**
   * A PC that lost what it took gets everything again. Once a day at most: one that says it has an entry its book never shows
   * would get it all at every connection.
   */
  async function forget(pcId: string): Promise<void> {
    const all = await readSent()
    const last = all[pcId]?.forgot
    if (last !== undefined && Math.abs(clock() - last) < FORGET_MS) return
    // Until each has its answer again the PC may have it all the same: one book of two may be lost, or an answer on its way.
    const entries = Object.entries(all[pcId]?.entries ?? {}).filter(([, m]) => !('why' in m)).map(([id]) => [id, { silent: 0, app: '', at: 0 }])
    await write(SENT, { ...all, [pcId]: { entries: Object.fromEntries(entries), forgot: clock() } })
  }

  const queued: Record<Kind, OwnBook> = { live: ownBookOn(books.live, 'live', serial), test: ownBookOn(books.test, 'test', serial) }

  return {
    /**
     * Before anything is paid for: throws when saveRun could not keep the run (files unreadable, disk full). Then notes
     * the provider of the run.
     */
    beforeRun: (provider: string): Promise<void> =>
      serial(async () => {
        await recover()
        // Deleted after a failed write too: what did fit would fill the last room.
        await f.write(TRIAL, '0'.repeat(TRIAL_BYTES)).finally(() => f.remove(TRIAL).catch(() => {}))
        await write(ASKED, [...new Set([...(await readAsked()), provider])])
      }),
    /** The providers this phone started a run with; in no backup and never sent to a PC. */
    asked: (): Promise<string[]> => serial(readAsked),
    /** In no backup and never sent to a PC either. */
    lessonTries: lessonTries({ read: () => serial(() => json(TRIES)), write: (v) => serial(() => write(TRIES, v)) }),
    /** False when the id was there already, or a restored run is not well-formed (it names its own file). */
    saveRun: (a: NewAnalysis, line: BookEntry | null, origin: Origin = 'own'): Promise<boolean> =>
      serial(async () => {
        if (origin === 'backup' && !checkImported(a)) return false
        const waiting = await recover()
        const key = keyOf(a)
        for (const o of ORIGINS) if ((await f.read(runFile(o, key, a.id))) !== null) return false
        const m: Marker = { key, id: a.id, line, origin }
        await write(PENDING, [...waiting, m])
        const path = runFile(origin, key, a.id)
        const failed = await write(path, a).then(() => null, (e: unknown) => ({ e }))
        // Writes the line; one that cannot be written waits in the marker. If only the rename of the run failed, this also
        // puts the finished temp file in place: an error now would make the user pay for the run again.
        await recover().catch(() => {})
        if (failed && (await f.read(path).catch(() => null)) === null) throw failed.e
        return true
      }),
    /** Newest first; own runs carry `from`. */
    list: (key: string, max = LIST_MAX): Promise<NewAnalysis[]> =>
      serial(async () => {
        const all: { id: string; origin: Origin }[] = []
        for (const origin of ORIGINS) for (const id of await idsIn(origin, key)) all.push({ id, origin })
        all.sort((x, y) => (x.id < y.id ? 1 : -1))
        const out: NewAnalysis[] = []
        const errors: unknown[] = []
        for (const { id, origin } of all) {
          if (out.length >= max) break
          // One unreadable file must not hide the others; it stays where it is.
          const a = checkSaved(await json(runFile(origin, key, id)).catch((e) => void errors.push(e)))
          if (a) out.push(origin === 'own' ? { ...a, from: 'phone' } : a)
        }
        // An empty list would read as "no analysis yet".
        if (!out.length && errors.length) throw errors[0]
        return out
      }),
    /** Own and restored runs first, then the copy of the paired PC's. */
    saved: (symbol: string, id: string, pcId: string | null): Promise<NewAnalysis | null> =>
      serial(async () => {
        const key = symbolFolder(symbol)
        return (await readRun(key, id)) ?? (await pcRuns(pcId, key)).find((a) => a.id === id) ?? null
      }),
    ownIds: (): Promise<{ key: string; id: string; origin: Origin }[]> =>
      serial(() =>
        allIds((e) => {
          throw e
        })
      ),
    readRun: (key: string, id: string): Promise<NewAnalysis | null> => serial(() => readRun(key, id)),
    /**
     * Keeps the PC's newest runs as the copy and gives it back. The PC leaves out older ones when all are too big for one answer
     * (analysisFiles.ts listRuns): copies older than its oldest stay.
     */
    setPcRuns: (pcId: string, key: string, runs: NewAnalysis[]): Promise<NewAnalysis[]> =>
      serial(async () => {
        const got = checked(runs, checkImported)
        const oldest = got.at(-1)?.id
        const older = oldest === undefined ? [] : (await pcRuns(pcId, key).catch(() => [])).filter((a) => a.id < oldest)
        const all = [...got, ...older].slice(0, LIST_MAX)
        await write(`${PC_RUNS}/${key}.json`, { pcId, runs: all })
        return all
      }),
    pcRuns: (pcId: string, key: string): Promise<NewAnalysis[]> => serial(() => pcRuns(pcId, key)),
    clearPc: (): Promise<void> =>
      serial(async () => {
        // Pairing again is the user's doing: what is found missing then may go again at once. No book shows a run without an
        // entry, or a result at an entry the PC still has, to be missing: these go once more, and the PC says if it has them.
        const again = ({ runs = {}, entries = {} }: { runs?: Sent; entries?: Sent } = {}) => {
          const has = (m: Mark | undefined) => !!m && 'ok' in m
          return {
            runs: Object.fromEntries(Object.entries(runs).filter(([id, m]) => !has(m) || has(entries[id]))),
            entries: Object.fromEntries(Object.entries(entries).map(([id, m]) => [id, has(m) ? { ok: true as const } : m]))
          }
        }
        const all = await readSent()
        if (Object.keys(all).length) await write(SENT, Object.fromEntries(Object.entries(all).map(([id, v]) => [id, again(v)])))
        // Only now: a copy that cannot be deleted must not keep the marks above from being written.
        for (const dir of ['ai/pc', PC_RUNS]) for (const n of await f.list(dir)) if (/\.(json|tmp)$/.test(n)) await f.remove(`${dir}/${n}`)
      }),
    sent: (pcId: string): Promise<{ runs: Sent; entries: Sent }> =>
      serial(async () => {
        const v = (await readSent())[pcId]
        return { runs: v?.runs ?? {}, entries: v?.entries ?? {} }
      }),
    /** What this PC took, refused or may have of the own entries. */
    side: (pcId: string | null): Promise<PcSide> =>
      serial(async () => {
        const marks = Object.entries((pcId === null ? undefined : (await readSent())[pcId])?.entries ?? {})
        const having = (k: string) => new Set(marks.filter(([, m]) => k in m).map(([id]) => id))
        return { pcId, refused: having('why'), taken: having('ok'), unsure: having('silent') }
      }),
    /** An undefined mark removes the one there is. */
    noteSent: (pcId: string, add: { runs: Sent; entries: Record<string, Mark | undefined> }): Promise<void> =>
      serial(async () => {
        const all = await readSent()
        const v = all[pcId]
        // An unanswered later result does not make the PC have an entry again that was forgotten meanwhile.
        const entries = Object.entries(add.entries).filter(([id, m]) => !(m && 'ok' in m && m.silent) || 'ok' in (v?.entries?.[id] ?? {}))
        await write(SENT, { ...all, [pcId]: { ...v, runs: { ...v?.runs, ...add.runs }, entries: { ...v?.entries, ...Object.fromEntries(entries) } } })
      }),
    forget: (pcId: string): Promise<void> => serial(() => forget(pcId)),
    /**
     * Keeps a PC's answer as the copy of its book, as setPc. `asked`: its side when the book was asked for; an entry it had
     * taken by then and the book lacks is lost there.
     */
    takeBook: (kind: Kind, pcId: string, answer: unknown, asked: PcSide): Promise<void> =>
      serial(async () => {
        await books[kind].setPc(pcId, answer)
        // As sent, not as checked: an entry of a newer app this one cannot read is there all the same.
        const there = (answer as { entries: unknown[] }).entries.map((e) => (isObj(e) && typeof e.id === 'string' ? e.id : null))
        if (asked.pcId !== pcId || there.includes(null)) return
        const ids = new Set(there)
        if ((await books[kind].ownData()).entries.some((e) => asked.taken.has(e.id) && !ids.has(e.id))) await forget(pcId)
      }),
    book: (kind: Kind): OwnBook => queued[kind],
    /** For the backup file (ownBackup.ts): one file that cannot be read keeps nothing else from it, and is never written over. */
    backup: {
      /** `whole`: false when a folder could not be read, or a run is still on its way into its place. */
      ids: () =>
        lenient(async () => {
          let whole = ready !== null && (await recover().then((left) => !left.length, () => false))
          const ids = await allIds(() => (whole = false))
          return { ids, whole }
        }),
      /** Null when the file cannot be read or holds no run. */
      read: (r: { key: string; id: string; origin: Origin }): Promise<NewAnalysis | null> => lenient(async () => checkSaved(await json(runFile(r.origin, r.key, r.id)).catch(() => null))),
      texts: (kind: Kind) => lenient(books[kind].texts),
      /** Adds a run checkImported took, unless it is here; false when its file here cannot be read. A failed write throws. */
      addRun: (a: NewAnalysis, origin: Origin): Promise<boolean> =>
        lenient(async () => {
          const key = keyOf(a)
          let at = origin
          try {
            for (const o of ORIGINS) {
              const path = runFile(o, key, a.id)
              const there = (await f.read(path)) !== null
              if (there && checkSaved(await json(path))) return true
              // writeFileAtomic looks at it too: unreadable, it would fail like a full disk.
              await f.read(path + '.tmp')
              // A file that holds no run gives way to the good one.
              if (there) at = o
            }
          } catch {
            return false
          }
          // No marker: killed on the way, the run is still in the backup file.
          await write(runFile(at, key, a.id), a)
          return true
        }),
      addText: (kind: Kind, text: string, origin: Origin): Promise<number> => lenient(() => books[kind].addText(text, origin))
    }
  }
}

export type OwnStore = ReturnType<typeof createOwnStore>
