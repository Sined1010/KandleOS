// What the phone keeps when it analyses on its own: its runs, the outbox of what the PC has not got yet, a copy of the
// PC's book text and a book view over both. No Capacitor and no node here; everything runs in one queue.
import { checkSaved, type NewAnalysis } from '../main/analysisRun.ts'
import { bookOn, type Book, type BookIo } from '../shared/analysis/bookStore.ts'
import { symbolFolder } from '../shared/types.ts'
import { writeFileAtomic, type Files } from './storeFile.ts'

// Not enforced here (no unsent run is dropped silently); the start gate checks it.
export const OUTBOX_MAX = 50
export const LIST_MAX = 20

type Kind = 'live' | 'test'
const KINDS: Kind[] = ['live', 'test']
const OUTBOX = 'ai/outbox.json'
const runsFile = (key: string) => `ai/runs/${key}.json`
const copyFile = (k: Kind) => `ai/pc-book-${k}.txt`

interface Outbox {
  runs: NewAnalysis[]
  /** Own book lines (JSON lines text) the PC has not got yet. */
  books: Record<Kind, string>
  /** When the PC copies were last set (ms), null if never. */
  copyAt: number | null
}

/** Same rule as the PC's runDir: a folder run has its own key, every other run the first symbol. */
const keyOf = (a: NewAnalysis) => (a.folderId ? `_folder-${a.folderId}` : symbolFolder(a.symbols[0]))

const checked = (v: unknown): NewAnalysis[] => (Array.isArray(v) ? v.map(checkSaved).filter((a): a is NewAnalysis => a !== null) : [])

// One instance for the whole app: the queue is per instance.
export function createOwnStore(f: Files, now: () => number = Date.now) {
  let queue: Promise<unknown> = Promise.resolve()
  const serial = <T>(fn: () => Promise<T>): Promise<T> => {
    const run = queue.then(fn)
    queue = run.catch(() => {})
    return run
  }

  // A read error propagates (the file may exist): treating it as empty would overwrite it. Broken JSON reads as empty;
  // a finished temp file stands in for a main file that is gone or broken (a kill between delete and rename).
  async function readJson(path: string): Promise<unknown> {
    for (const p of [path, path + '.tmp']) {
      const text = await f.read(p)
      if (text === null) continue
      try {
        return JSON.parse(text)
      } catch {
        continue
      }
    }
    return null
  }
  const readRuns = async (key: string) => checked(await readJson(runsFile(key)))
  async function readOutbox(): Promise<Outbox> {
    const v = (await readJson(OUTBOX)) as Partial<Outbox> | null
    const b = v?.books
    const str = (k: Kind) => (typeof b?.[k] === 'string' ? b[k] : '')
    return { runs: checked(v?.runs), books: { live: str('live'), test: str('test') }, copyAt: typeof v?.copyAt === 'number' && Number.isFinite(v.copyAt) ? v.copyAt : null }
  }
  const writeOutbox = (o: Outbox) => writeFileAtomic(f, OUTBOX, JSON.stringify(o))

  const ioOf = (k: Kind): BookIo => ({
    read: () => serial(async () => ((await f.read(copyFile(k))) ?? '') + '\n' + (await readOutbox()).books[k]),
    append: (text) =>
      serial(async () => {
        const o = await readOutbox()
        o.books[k] += text
        await writeOutbox(o)
      })
  })
  // settle and addLesson stay off: the PC settles and writes lessons; the phone only adds and gives up.
  const makeBook = (k: Kind): Book => ({ ...bookOn(ioOf(k)), settle: async () => {}, addLesson: async () => {} })
  let books = { live: makeBook('live'), test: makeBook('test') }

  return {
    saveRun: (a: NewAnalysis) =>
      serial(async () => {
        const key = keyOf(a)
        // Outbox first: a kill between the two never leaves a listed run that is not transferred.
        const o = await readOutbox()
        if (!o.runs.some((x) => x.id === a.id)) {
          o.runs = [a, ...o.runs]
          await writeOutbox(o)
        }
        try {
          const list = await readRuns(key)
          if (!list.some((x) => x.id === a.id)) await writeFileAtomic(f, runsFile(key), JSON.stringify([a, ...list].slice(0, LIST_MAX)))
        } catch {
          // The run is safe in the outbox and reaches the PC; a missing list entry must not fail a paid run.
        }
      }),
    list: (key: string) => serial(() => readRuns(key)),
    saved: (symbol: string, id: string) => serial(async () => (await readRuns(symbolFolder(symbol))).find((a) => a.id === id) ?? null),
    book: (kind: Kind): Book => books[kind],
    pending: () => serial(async () => {
      const o = await readOutbox()
      return { runs: o.runs, books: o.books }
    }),
    outboxCount: () => serial(async () => (await readOutbox()).runs.length),
    copyAge: () => serial(async () => {
      const t = (await readOutbox()).copyAt
      return t === null ? null : now() - t
    }),
    /** One step: sets the PC copies, drops the sent runs and the sent start of the own lines, rebuilds the books. */
    confirmSent: (runIds: string[], sentBooks: Record<Kind, string>, copies?: Partial<Record<Kind, string>>) =>
      serial(async () => {
        const o = await readOutbox()
        // Copies first: if the app dies after this, the entry is in both places and the book counts it once.
        for (const k of KINDS) if (copies?.[k] !== undefined) await writeFileAtomic(f, copyFile(k), copies[k])
        if (copies) o.copyAt = now()
        o.runs = o.runs.filter((r) => !runIds.includes(r.id))
        for (const k of KINDS) if (o.books[k].startsWith(sentBooks[k])) o.books[k] = o.books[k].slice(sentBooks[k].length)
        await writeOutbox(o)
        books = { live: makeBook('live'), test: makeBook('test') }
      })
  }
}

export type OwnStore = ReturnType<typeof createOwnStore>
