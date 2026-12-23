// What the PC takes from a phone's own analyses (plan 1d-3): runs and book lines are foreign input, checked here
// without electron; analysis.ts hands in where they are stored.
import { canServe } from '../data/analysisData.ts'
import { asOfDay } from '../shared/analysis/asof.ts'
import { FROM_FILE, giveUpAt, pct, type BookEntry, type BookKind, type BookSettlement, type H, isDevice, withoutDevice } from '../shared/analysis/book.ts'
import { parseLine, type Book, type Line, type PcBook } from '../shared/analysis/bookStore.ts'
import { benchmarkFor } from '../shared/analysis/coverage.ts'
import type { Backup } from '../shared/backup.ts'
import { checkImported, checkSaved, type NewAnalysis } from './analysisRun.ts'

const KINDS = ['live', 'test'] as const
type Kind = (typeof KINDS)[number]
const MAX_RUNS = 10
const MAX_BOOK_BYTES = 2 * 1024 * 1024
/** Of the runs and books of one transfer together. */
const MAX_BATCH_BYTES = 3 * 1024 * 1024
/** A phone writes no longer line. */
const MAX_LINE = 4000
const DAY_MS = 86400 * 1000
/** Throws when the run's file is there but cannot be read now, as hasRun. */
type RunOf = (symbol: string, id: string) => Promise<NewAnalysis | null>
interface Io<K extends BookKind> {
  /** False when the run is there already. */
  saveRun(a: NewAnalysis): Promise<boolean>
  hasRun(a: NewAnalysis): Promise<boolean>
  runOf: RunOf
  /** What the runs of phones take on the PC. */
  phoneRuns(): Promise<{ n: number; bytes: number }>
  /** Whether the PC loads the prices of this entry, and of its index, from the entry's source. */
  hasSource(e: BookEntry): boolean
  book(kind: K): Pick<Book, 'merge' | 'read'>
  /** When the run going on on the PC now began (ms), or null; read once, as the import comes in. */
  ownStart?(): number | null
  /** The paired phone the import comes from; noted at everything taken over (BookEntry.device). */
  device?: string
}

/**
 * About twice what a phone can make at most (23.12., from made-up data): a run of 775 KB (three answers of 32 000 tokens
 * and a full fact sheet), a note of 1 038 characters (ten firm names), 1 117 facts; far more than the 28 gaps and 2 calls
 * seen in tests. `note` and the numbers of notes (also that of the limits), facts and gaps keep numberCheck.ts fast: it
 * searches them all for each quote, which grows with the square of a note's length.
 * `phoneRuns` and `phoneBytes`: all runs of phones on the PC together.
 */
export const LIMITS = { runBytes: 1536 * 1024, note: 4000, notes: 200, facts: 2000, gaps: 500, calls: 500, phoneRuns: 2000, phoneBytes: 500 * 1024 * 1024 } as const
const amount = (v: unknown): boolean => Number.isFinite(v) && (v as number) >= 0

/** Why the PC does not take a run or entry; the phone has a text for each. */
export type Why = 'size' | 'format' | 'provider' | 'clock' | 'time' | 'full' | 'noRun'
/** What the PC says to each id: taken over now, there already, or why not. */
export type Answer = 'new' | 'have' | Why
type Answers = Map<string, Answer>
const took = (a: Answer | undefined): boolean => a === 'new' || a === 'have'
/** An id may come twice: that the PC has it counts, else the first refusal. */
const note = (to: Answers, id: unknown, a: Answer): void => {
  if (typeof id === 'string' && (!to.has(id) || (took(a) && !took(to.get(id))))) to.set(id, a)
}
// The phone's own providers (aiRoute.ts CLOUD; a test keeps both equal): never a local model, nor one added later.
export const PHONE_PROVIDERS = ['anthropic', 'openai', 'google', 'deepseek', 'qwen']
const cloud = (provider: string) => PHONE_PROVIDERS.includes(provider)

/**
 * A phone's run, or why it is refused: as from a backup, but of limited size, no replay of its own, never the replay book, only
 * a cloud provider, not made in the future and with no cut-off (seconds) after it was made (ms). Only upper bounds: a
 * thesis review keeps an old cut-off.
 */
export function checkPhoneRun(v: unknown, now = Date.now()): NewAnalysis | Why {
  let a: NewAnalysis | null
  try {
    if (Buffer.byteLength(JSON.stringify(v) ?? '') > LIMITS.runBytes) return 'size'
    a = checkImported(v)
  } catch {
    // Nested by the thousand, or an object where a text belongs: one odd run must not end the whole import.
    return 'format'
  }
  if (!a) return 'format'
  for (const list of [a.sheet.notes, a.sheet.limits ?? []]) if (list.length > LIMITS.notes || list.some((n) => n.length > LIMITS.note)) return 'size'
  if (a.sheet.facts.length > LIMITS.facts || a.sheet.gaps.length > LIMITS.gaps || (a.followUp?.calls?.length ?? 0) > LIMITS.calls) return 'size'
  if ([a.rating?.reason, a.rating?.risk].some((x) => x && x.length > LIMITS.note)) return 'size'
  // The sheet's symbols stand in the instructions to the model (prompts.ts). A comparison leaves out values without prices.
  const known = new Set<unknown>(a.symbols)
  const named: unknown = a.sheet.symbols
  if (!Array.isArray(named) || !named.length || named.length > a.symbols.length || !named.every((x) => known.has(x))) return 'format'
  // The panel's estimate of cost and duration (cost.ts) reads both.
  if (a.durationSec !== undefined && !amount(a.durationSec)) return 'format'
  if (a.tokens !== undefined && !(amount(a.tokens?.in) && amount(a.tokens?.out))) return 'format'
  // Only a thesis review of a PC's replay run is marked replay on a phone; it writes no book.
  if ((a.replay && a.method !== 'thesis') || (a.book !== undefined && a.book !== 'live' && a.book !== 'test')) return 'format'
  if (!cloud(a.provider)) return 'provider'
  // The id as runAnalysis builds it: the lists are sorted by it. First the time, so asOfDay only gets a real one.
  if (a.id.split('_')[1] !== String(a.createdAt) || !a.id.startsWith(asOfDay(Math.floor(a.createdAt / 1000)))) return 'format'
  if (a.createdAt > now + DAY_MS) return 'clock'
  return a.asOf * 1000 > a.createdAt + DAY_MS ? 'time' : a
}

/** 0 for one nested too deep to be written: checkPhoneRun refuses it. */
function bytesOf(run: unknown): number {
  try {
    return Buffer.byteLength(JSON.stringify(run) ?? '')
  } catch {
    return 0
  }
}

export function checkPhoneBatch(v: unknown): { runs: unknown[]; books: Partial<Record<Kind, string>> } | null {
  const { runs, books = {} } = (v && typeof v === 'object' ? v : {}) as Record<string, unknown>
  if (!Array.isArray(runs) || runs.length > MAX_RUNS || !books || typeof books !== 'object' || Array.isArray(books)) return null
  const out: Partial<Record<Kind, string>> = {}
  let bytes = runs.reduce<number>((n, r) => n + bytesOf(r), 0)
  for (const [k, text] of Object.entries(books)) {
    if (!KINDS.includes(k as Kind) || typeof text !== 'string' || Buffer.byteLength(text, 'utf8') > MAX_BOOK_BYTES) return null
    out[k as Kind] = text
    bytes += Buffer.byteLength(text, 'utf8')
  }
  return bytes > MAX_BATCH_BYTES ? null : { runs, books: out }
}

/**
 * Why an entry is none a run on a phone wrote, or null: a cloud model, sources its value and index can have, the bar (seconds)
 * before the decision (ms), a cut-off of that day (a phone runs no replay; an old one would pass a known result off as a
 * forecast), no future date, and its run is on the PC: the rating of this symbol and book with the same id, made when the entry was decided
 * (runAnalysis gives both the same time) and saying the same. `e` is checked (parseBookEntry), so it may name a run file.
 */
async function refusal(e: BookEntry, kind: Kind, now: number, runOf: RunOf): Promise<Why | null> {
  if (e.book !== kind) return 'format'
  if (!cloud(e.provider)) return 'provider'
  // A phone measures against the same index; any other would only cost the PC a request.
  if (!canServe(e.source, e.symbol) || (e.bench !== null && (e.bench !== benchmarkFor(e.symbol) || !canServe(e.benchSource, e.bench)))) return 'format'
  if (e.decidedAt > now + DAY_MS) return 'clock'
  if (e.baseTime * 1000 > e.decidedAt || e.asOf * 1000 < e.decidedAt - DAY_MS) return 'time'
  const r = await runOf(e.symbol, e.id)
  return !!r && r.method === 'rating' && r.book === kind && r.symbols[0] === e.symbol && r.createdAt === e.decidedAt &&
    r.rating?.final === e.rating && r.provider === e.provider && r.model === e.model && r.asOf === e.asOf ? null : 'noRun'
}

/**
 * In percent: 121, 151, 201 and 301 times the price. A reverse split of 1:100 the source did not adjust alone gives
 * +9 900 %; what is left is for the value's own rise meanwhile, to 1.2, 1.5, 2 and 3 times.
 */
const MAX_RETURN: Record<H, number> = { 5: 12_000, 20: 15_000, 60: 20_000, 120: 30_000 }
/** Whole exchanges were shut for four weeks (Moscow 2022). */
const ENTRY_WITHIN = 30 * 86400

/**
 * Whether a result another device worked out fits its entry, as settleBook gives it (the return in percent, to 0.01).
 * Whether its prices are real nobody can check here.
 */
export function consistent(s: BookSettlement, e: BookEntry, now: number): boolean {
  const near = (a: number, b: number) => Math.abs(a - b) <= 0.01
  return (
    s.entryTime > e.baseTime &&
    s.entryTime <= e.asOf + ENTRY_WITHIN &&
    // `h` daily bars apart; a day of slack for the hour of a bar.
    s.exitTime >= s.entryTime + (s.h - 1) * 86400 &&
    // At most as long as the book waits for a result, here from the entry on: thinly traded values miss days.
    s.exitTime <= giveUpAt({ ...e, baseTime: s.entryTime }, s.h) &&
    s.exitTime * 1000 <= now &&
    s.ret <= MAX_RETURN[s.h] &&
    near(s.ret, pct(s.entry, s.exit)) &&
    (s.benchRet === null || (e.bench !== null && s.benchRet >= -100 && s.benchRet <= MAX_RETURN[s.h] && near(s.excess!, s.ret - s.benchRet)))
  )
}

// One import at a time: two at once would both take the last free place.
let queue: Promise<unknown> = Promise.resolve()
const serial = <T>(fn: () => Promise<T>): Promise<T> => {
  const run = queue.then(fn)
  queue = run.catch(() => {})
  return run
}

/**
 * Takes the runs and book lines a phone sends; every id sent gets its answer. None have an entry line without a readable id,
 * and a run (with its entry) whose file on the PC cannot be read now, or that may have the id of the PC's own run: the phone
 * sends those again. `paired` is asked before every write: a phone removed meanwhile gets nothing more in. `changed` is
 * called at the end when anything was written, also by an import that then failed.
 */
export async function importBatch(batch: unknown, io: Io<Kind>, now = Date.now(), paired: () => boolean = () => true, changed: () => void = () => {}): Promise<{ runs: Record<string, Answer>; entries: Record<string, Answer> }> {
  const b = checkPhoneBatch(batch)
  if (!b) throw new Error('bad-batch')
  // A run of the PC gets its id just after its start, and its entry would find that id taken in the book. The start is no
  // secret to a phone, so nothing from around it, nor from after now (for a run yet to start), is taken yet.
  const start = io.ownStart?.() ?? null
  const mayBeOwn: MayBeOwn = (ms) => ms > now || (start !== null && Math.abs(ms - start) < 10_000)
  let wrote = false
  const check = () => {
    if (!paired()) throw new Error('removed')
  }
  const guarded: Io<Kind> = {
    ...io,
    saveRun: async (a) => {
      check()
      const isNew = await io.saveRun(a)
      wrote ||= isNew
      return isNew
    },
    book: (kind) => {
      const own = io.book(kind)
      return {
        read: own.read,
        merge: async (...a) => {
          check()
          const n = await own.merge(...a)
          wrote ||= n > 0
          return n
        }
      }
    }
  }
  try {
    const { runs, entries } = await serial(async () => (check(), importPhone(b, guarded, now, io.device, mayBeOwn)))
    return { runs: Object.fromEntries(runs), entries: Object.fromEntries(entries) }
  } finally {
    if (wrote) changed()
  }
}

/**
 * The runs and the book of a backup file: a phone's pass the checks of the transfer (not its batch size), a PC's those of a
 * backup. Returns how many runs and book entries of a phone's file did not come in and are not on the PC already, and
 * `unpurged` when it took back a wish to delete what a removed phone sent.
 */
export const importBackup = (b: Pick<Backup, 'from' | 'aiAnalyses' | 'decisions'>, io: Io<BookKind> & { /** Takes back every wish to delete what a phone sent; whether there was one. */ forgetPurges(): Promise<boolean> }, now = Date.now()): Promise<{ runs: number; entries: number; unpurged?: true }> =>
  serial(async () => {
    // First: what a file brings back may be of a removed phone, and the next start would delete it unasked.
    const unpurged = (await io.forgetPurges()) && { unpurged: true as const }
    if (b.from === 'phone') {
      const { refused, entries, silent } = await importPhone({ runs: b.aiAnalyses ?? [], books: b.decisions ?? {} }, io, now, FROM_FILE)
      let runs = 0
      for (const v of refused) if (!(await isThere(v, io.hasRun))) runs++
      return { runs, entries: [...entries.values()].filter((a) => !took(a)).length + silent, ...unpurged }
    }
    for (const v of b.aiAnalyses ?? []) {
      const a = checkImported(v)
      // A file that cannot be read now stays as it is.
      if (a && !(await io.hasRun(a).catch(() => true))) await io.saveRun(a)
    }
    for (const k of ['live', 'replay', 'test'] as const) if (b.decisions?.[k]) await io.book(k).merge(b.decisions[k], k)
    return { runs: 0, entries: 0, ...unpurged }
  })

/** A refused run may name a file only with the id, symbol and folder checkSaved took. */
async function isThere(v: unknown, hasRun: (a: NewAnalysis) => Promise<boolean>): Promise<boolean> {
  try {
    const a = checkSaved(v)
    return !!a && (await hasRun(a))
  } catch {
    return false
  }
}

type Books = Partial<Record<Kind, string>>
type Origin = Pick<BookEntry, 'from' | 'gotAt' | 'device'>
/** Whether an id made at that time (ms) may be one of the PC's own; never for a file the user picked. */
type MayBeOwn = (ms: number) => boolean
async function importPhone(b: { runs: unknown[]; books: Books }, io: Io<Kind>, now: number, device: string | undefined, mayBeOwn: MayBeOwn = () => false): Promise<{ runs: Answers; entries: Answers; refused: unknown[]; /** Entries that got no answer. */ silent: number }> {
  // Over whatever the phone wrote there.
  const origin: Origin = { from: 'phone', gotAt: now, ...(device && { device }) }
  const runs: Answers = new Map()
  const entries: Answers = new Map()
  const refused: unknown[] = []
  const unanswered = new Set<string>()
  const used = b.runs.length ? await io.phoneRuns() : { n: 0, bytes: 0 }
  for (const v of b.runs) {
    const a = checkPhoneRun(v, now)
    const answer = typeof a === 'string' ? a : await takeRun({ ...withoutDevice(a), ...origin }, io, used, mayBeOwn)
    if (!answer && typeof a !== 'string') unanswered.add(a.id)
    if (answer) note(runs, (v as { id?: unknown } | null)?.id, answer)
    if (!answer || !took(answer)) refused.push(v)
  }
  let silent = 0
  for (const kind of KINDS) if (b.books[kind]) silent += await takeBook(b.books[kind], kind, io, now, origin, runs, entries, (e) => mayBeOwn(e.decidedAt) || (unanswered.has(e.id) && !runs.has(e.id)))
  return { runs, entries, refused, silent }
}

/** Counts a run it saved into `used`; null when nobody can tell now whether the PC has it. */
async function takeRun(a: NewAnalysis, io: Io<Kind>, used: { n: number; bytes: number }, mayBeOwn: MayBeOwn): Promise<Answer | null> {
  const there = await io.hasRun(a).catch(() => null)
  if (there !== false) return there && 'have'
  if (mayBeOwn(a.createdAt)) return null
  const bytes = Buffer.byteLength(JSON.stringify(a))
  if (used.n >= LIMITS.phoneRuns || used.bytes + bytes > LIMITS.phoneBytes) return 'full'
  if (!(await io.saveRun(a))) return 'have'
  used.n++
  used.bytes += bytes
  return 'new'
}

/**
 * The entries, manual give-ups and results of a phone's book text; lessons and automatic give-ups are the PC's own. A result
 * counts only for an entry of a phone whose source the PC lacks: any other the PC works out itself. `runs`: the answers to
 * the runs of this import; `later`: entries that get none now. Returns how many readable entries got none.
 */
async function takeBook(text: string, kind: Kind, io: Io<Kind>, now: number, origin: Origin, runs: Answers, entries: Answers, later: (e: BookEntry) => boolean): Promise<number> {
  const there = new Map((await io.book(kind).read()).entries.map((e) => [e.id, e]))
  const fresh = new Map<string, BookEntry>()
  const rest: Line[] = []
  const seen = new Set<string>()
  let silent = 0
  let n = 0
  for (const l of text.split('\n')) {
    // Too short to name an id.
    if (l.length < 19) continue
    // The PC's other work gets its turn: broken lines are slow, and a book has room for 100 000.
    if (++n % 200 === 0) await new Promise((ok) => setImmediate(ok))
    const long = l.length > MAX_LINE
    const line = long ? null : parseLine(l)
    const id = line ? 'entry' in line && line.entry.id : entryId(l)
    if (id && there.has(id)) note(entries, id, 'have')
    else if (!line) note(entries, id, long ? 'size' : 'format')
    else if (!('entry' in line)) rest.push(line)
    // The first line of an id decides, as in the book: a repeated one must not read the run file again.
    else if (!seen.has(line.entry.id)) {
      const e = line.entry
      seen.add(e.id)
      const why = e.decidedAt <= now + DAY_MS && later(e) ? undefined : await refusal(e, kind, now, io.runOf).catch(() => undefined)
      if (why === undefined) {
        silent++
        continue
      }
      const run = runs.get(e.id)
      if (!why) fresh.set(e.id, { ...withoutDevice(e), ...origin })
      // The reason of its run says more, and after "full" the phone tries both again.
      else note(entries, e.id, why === 'noRun' && run && !took(run) ? run : why)
    }
  }
  // Also at an entry of another pairing: a phone paired again brings the later results of its old ones.
  const device = origin.device ? { device: origin.device } : {}
  const results = rest.flatMap((l): Line[] => {
    if (!('settled' in l) && !('dropped' in l)) return []
    const e = ((id) => there.get(id) ?? fresh.get(id))('settled' in l ? l.settled : l.dropped)
    // Of its own entries the phone gives up nothing this way: it asks the PC (analysis.giveUp).
    if ('dropped' in l) return l.manual && e?.from === 'phone' ? [{ ...withoutDevice(l), ...device }] : []
    return e?.from === 'phone' && consistent(l.s, e, now) && !io.hasSource(e) ? [{ settled: l.settled, s: { ...withoutDevice(l.s), by: 'phone', ...device } }] : []
  })
  const lines = [...[...fresh.values()].map((entry): Line => ({ entry })), ...results]
  if (lines.length) await io.book(kind).merge(lines.map((l) => JSON.stringify(l)).join('\n'), kind, Math.floor(now / 1000))
  for (const id of fresh.keys()) note(entries, id, 'new')
  return silent
}

interface DropIo {
  runsOf(device: string): Promise<{ files: string[]; unread: number }>
  removeRun(file: string): Promise<void>
  book(kind: Kind): Pick<PcBook, 'read' | 'drop'>
}
/** Only ever one pairing's: never what came without an id or from a file. */
function onlyPhone(device: string): void {
  if (!isDevice(device) || device === FROM_FILE) throw new Error('no phone')
}

/** `results`: also the give-ups, only those at entries of others. `unsure`: a file could not be read, so there may be more. */
export interface Taken {
  runs: number
  entries: number
  results: number
  unsure: boolean
}

/** What the PC took over from a paired phone and still has: just what dropPhone deletes. */
export async function takenFrom(device: string, io: DropIo): Promise<Taken> {
  onlyPhone(device)
  const { files, unread } = await io.runsOf(device)
  const n = { runs: files.length, entries: 0, results: 0, unsure: unread > 0 }
  for (const kind of KINDS) {
    const b = await io.book(kind).read()
    const own = new Set(b.entries.filter((e) => e.device === device).map((e) => e.id))
    n.entries += own.size
    n.results += [...b.settled, ...b.dropped].filter((r) => r.device === device && !own.has(r.id)).length
  }
  return n
}

/**
 * Deletes for good what came from a phone that is no longer paired (the user asked for it): behind an import still running,
 * which writes nothing more for it. The runs first: paired again before a second try, the phone notices only entries that
 * are gone, never runs. Goes on over a failure and throws the first one at the end; calling it again deletes the rest.
 */
export const dropPhone = (device: string, io: DropIo): Promise<void> =>
  serial(async () => {
    onlyPhone(device)
    const { files, unread } = await io.runsOf(device)
    const errors: unknown[] = unread ? [new Error('unread')] : []
    for (const f of files) await io.removeRun(f).catch((e) => void errors.push(e))
    for (const kind of KINDS) await io.book(kind).drop(device).catch((e) => void errors.push(e))
    if (errors.length) throw errors[0]
  })

/** The id in an entry line parseLine refuses, if it can be read. */
function entryId(line: string): string | null {
  try {
    const id = (JSON.parse(line) as { entry?: { id?: unknown } } | null)?.entry?.id
    return typeof id === 'string' ? id : null
  } catch {
    return null
  }
}

/** Open entries whose value or index comes from a source the PC does not use for it now; `pick` names those it uses. */
export function noSourceIds(entries: BookEntry[], open: (id: string) => boolean, pick: (symbol: string) => string[]): string[] {
  const off = (symbol: string, source: string | null) => source === null || !pick(symbol).includes(source)
  return entries.filter((e) => open(e.id) && (off(e.symbol, e.source) || (e.bench !== null && off(e.bench, e.benchSource)))).map((e) => e.id)
}
