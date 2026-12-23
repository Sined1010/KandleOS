// Copies the phone's own runs and book entries to the paired PC (link.ts, after a good hello). Nothing leaves the phone, and
// an id counts as handed over only with the PC's valid answer to the call that carried it. No Capacitor here.
import type { NewAnalysis } from '../main/analysisRun.ts'
import { LIMITS, type Why } from '../main/phoneImport.ts'
import { usePcStatus } from '../renderer/src/lib/pcStatus.ts'
import { expectedEnd, type BookData, type H } from '../shared/analysis/book.ts'
import { isObj } from '../shared/types.ts'
import type { Offline } from './linkClient.ts'
import { EMPTY, linesOf, type Kind } from './ownBook.ts'
import type { Mark, OwnStore, Sent } from './ownStore.ts'
import type { Call } from './remote.ts'

const KINDS: Kind[] = ['live', 'test']
const MAX_RUNS = 10
/** Entries per call: together small beside a run, and far from the 2 MB the PC takes of a book. */
const MAX_ITEMS = 200
/** The PC takes no more in one call (phoneImport.ts). */
const MAX_CALL = 3 * 1024 * 1024
/** A full PC, or one that keeps giving no answer to a run, is not sent it again for so long: up to 1.5 MB each time. */
const REST_MS = 86_400_000
/** After unknown-op, or two failures in a row. */
const PAUSE_MS = 30 * 60_000
const WHYS: Record<Why, true> = { size: true, format: true, provider: true, clock: true, time: true, full: true, noRun: true }

type Result = { sent: number; refused: number }
type Pc = { pcId: string; app: string }
interface Item {
  id: string
  run: NewAnalysis | null
  line: { kind: Kind; text: string; h: H[] } | null
}

/** One PC at a time; gone with the app, which only means an earlier try. `stale`: books to fetch, as entries went over. */
let state = { pcId: '', fails: 0, until: 0, stale: new Set<Kind>() }

const bytesOf = (v: unknown) => new TextEncoder().encode(JSON.stringify(v)).length

const tries = (m: Mark | undefined): number => (m && 'silent' in m && m.silent) || 0
const rested = (at: number, now: number): boolean => Math.abs(now - at) >= REST_MS

/** The results and give-ups by hand of each entry, the only ones the PC takes; both only once their time is over on its clock. */
function closedOf(b: BookData, now: number): Map<string, Pick<BookData, 'settled' | 'dropped'>> {
  const byId = new Map(b.entries.map((e) => [e.id, { e, settled: [] as BookData['settled'], dropped: [] as BookData['dropped'] }]))
  for (const s of b.settled) if (s.exitTime * 1000 <= now) byId.get(s.id)?.settled.push(s)
  for (const d of b.dropped) {
    const x = byId.get(d.id)
    if (x && d.manual && now / 1000 > expectedEnd(x.e, d.h)) x.dropped.push(d)
  }
  return byId
}

/** Whether to send what the PC said this about (or nothing, or never got). */
function isDue(m: Mark | undefined, app: string, now: number): boolean {
  if (!m) return true
  if ('ok' in m) return false
  // Another version may know what the last one refused.
  if (m.app !== app) return true
  // Without an answer for the first time: a run of the PC may be going on beside it, so the next connection tries again.
  return 'silent' in m ? m.silent < 2 || rested(m.at, now) : m.why === 'full' && rested(m.at, now)
}

const tookIt = (answer: unknown): boolean => answer === 'new' || answer === 'have'

/** What to note for an id; anything but an answer of the fixed list is none. */
function markOf(answer: unknown, before: Mark | undefined, app: string, now: number, h?: H[]): Mark {
  if (tookIt(answer)) return { ok: true, ...(h?.length && { h }) }
  const silent = (before && 'app' in before && before.app === app ? tries(before) : 0) + 1
  // The PC has the entry; only what came later is still to go.
  if (before && 'ok' in before) return { ...before, silent, app, at: now }
  if (typeof answer === 'string' && Object.hasOwn(WHYS, answer)) return { why: answer, app, at: now }
  return { silent, app, at: now }
}

async function sendDue(call: Call, store: OwnStore, { pcId, app }: Pc, now: number, res: Result): Promise<void> {
  const { runs, entries } = await store.sent(pcId)
  if (Object.values(runs).some((m) => 'why' in m && m.why === 'full' && !isDue(m, app, now))) return

  const lines = new Map<string, Item['line']>()
  for (const kind of KINDS) {
    // A book that cannot be read now holds up no run; its entries follow.
    const b = await store.book(kind).own().catch(() => EMPTY)
    const copy = await store.book(kind).copy(pcId).catch(() => null)
    const there = new Set([...(copy?.settled ?? []), ...(copy?.dropped ?? [])].map((r) => `${r.id}#${r.h}`))
    const closed = closedOf(b, now)
    for (const e of b.entries) {
      const m = entries[e.id]
      const { settled, dropped } = closed.get(e.id)!
      const h = [...settled, ...dropped].map((r) => r.h)
      // A result that came later, as after unpairing, goes once: the PC does not say whether it used it.
      const later = m && 'ok' in m && h.some((x) => !m.h?.includes(x) && !there.has(`${e.id}#${x}`)) && (tries(m) < 2 || rested(m.at!, now))
      if (later || isDue(m, app, now)) lines.set(e.id, { kind, h, text: linesOf({ ...EMPTY, entries: [e], settled, dropped }) })
    }
  }

  const todo: { id: string; key: string | null; line: Item['line']; again: boolean }[] = []
  const here = new Set<string>()
  // shortcut: lists every folder of runs at each connection; keep the ids in the store once hundreds of values make that slow.
  for (const { origin, key, id } of await store.ownIds()) {
    // The id holds the time of the run; the PC gives no answer to one after its clock.
    if (origin !== 'own') continue
    here.add(id)
    if (Number(id.split('_')[1]) > now) continue
    const run = isDue(runs[id], app, now)
    const line = lines.get(id) ?? null
    // The PC takes an entry only with its run, or once it has that.
    if (run || (line && 'ok' in runs[id])) todo.push({ id, key: run ? key : null, line, again: tries((run ? runs : entries)[id]) > 0 })
  }
  // Its run did not fit into the backup file this phone was set up from: the PC has it from before, or says what is missing.
  for (const [id, line] of lines) if (!here.has(id) && Number(id.split('_')[1]) <= now) todo.push({ id, key: null, line, again: tries(entries[id]) > 0 })
  // What got no answer goes last and alone: whatever is wrong with it holds up nothing else.
  todo.sort((a, b) => Number(a.again) - Number(b.again) || (a.id < b.id ? -1 : 1))

  const of = (from: Record<string, unknown>, id: string) => (Object.hasOwn(from, id) ? from[id] : undefined)
  const note = async (items: Item[], answer: { runs: Record<string, unknown>; entries: Record<string, unknown> }): Promise<Sent> => {
    const add = { runs: {} as Sent, entries: {} as Sent }
    for (const { id, run, line } of items) {
      if (run) add.runs[id] = markOf(of(answer.runs, id), runs[id], app, now)
      if (line) add.entries[id] = markOf(of(answer.entries, id), entries[id], app, now, line.h)
    }
    await store.noteSent(pcId, add)
    for (const { id, line } of items) if (line && 'ok' in add.entries[id] && !tries(add.entries[id])) state.stale.add(line.kind)
    res.sent += Object.values(add.runs).filter((m) => 'ok' in m).length
    res.refused += Object.values(add.runs).filter((m) => 'why' in m).length
    return add.runs
  }

  /** False ends the round: the PC is full (the rest would go up only to be refused), or lost what it took. */
  const send = async (items: Item[]): Promise<boolean> => {
    const books: Partial<Record<Kind, string>> = {}
    for (const { line } of items) if (line) books[line.kind] = (books[line.kind] ?? '') + line.text
    // Before it goes: from here on the PC may have them, also if the app ends before the answer, and no lesson is paid for twice.
    const fresh = items.filter(({ id, line }) => line && !entries[id]).map(({ id }) => id)
    const mark = (m: Mark | undefined) => store.noteSent(pcId, { runs: {}, entries: Object.fromEntries(fresh.map((id) => [id, m])) })
    if (fresh.length) await mark({ silent: 0, app, at: now })
    try {
      const a = await call('analysis.import', { runs: items.flatMap((i) => i.run ?? []), books }, 60_000)
      if (!isObj(a) || !isObj(a.runs) || !isObj(a.entries)) throw new Error('bad-answer')
      const noted = await note(items, { runs: a.runs, entries: a.entries })
      state.fails = 0
      const answers = a.entries
      if (items.some(({ id, line }) => line && 'ok' in (entries[id] ?? {}) && typeof of(answers, id) === 'string' && !tookIt(of(answers, id)))) {
        await store.forget(pcId)
        return false
      }
      return !Object.values(noted).some((m) => 'why' in m && m.why === 'full')
    } catch (e) {
      // Sent without a valid answer: a run the PC or the way there fails over must not be the first again every time.
      if (!(e as Offline).gone && !['busy', 'unknown-op', 'not-paired', 'removed'].includes((e as Error).message)) await note(items, { runs: {}, entries: {} }).catch(() => {})
      // These never reached the book of the PC.
      else if (fresh.length) await mark(undefined).catch(() => {})
      throw e
    }
  }

  let items: Item[] = []
  let bytes = 0
  for (const { id, key, line, again } of todo) {
    // Read only now: together they may be hundreds of MB. One that cannot be read stays here.
    const run = key === null ? null : await store.readRun(key, id).catch(() => null)
    if (key !== null && !run) continue
    const size = run ? bytesOf(run) : 0
    if (size > LIMITS.runBytes) {
      await note([{ id, run, line }], { runs: { [id]: 'size' }, entries: { [id]: 'size' } })
      continue
    }
    const more = size + (line ? bytesOf(line.text) : 0)
    if (items.length && (again || items.length === MAX_ITEMS || (run && items.filter((i) => i.run).length === MAX_RUNS) || bytes + more > MAX_CALL)) {
      if (!(await send(items))) return
      items = []
      bytes = 0
    }
    items.push({ id, run, line })
    bytes += more
  }
  if (items.length) await send(items)
}

/** The PC's state of what it took counts from now on, so it settles first: else results the phone had would be gone for a while. */
async function fetchBooks(call: Call, store: OwnStore, { pcId }: Pc): Promise<void> {
  for (const kind of state.stale) {
    const asked = await store.side(pcId)
    const answer = await call('analysis.settle', kind, 60_000)
    // As analysisView.ts `fresh`: nothing is awaited between this and the store.
    if (usePcStatus.getState().pcId !== pcId) throw new Error('not-paired')
    await store.takeBook(kind, pcId, answer, asked)
    state.stale.delete(kind)
  }
}

/**
 * Books to fetch although nothing goes over. Without a copy, as after pairing with the same PC again: the user may have
 * deleted there what it took. At the `start` of the app, which may have ended between a sending and its fetch: the copy lacks
 * an open entry the PC took.
 */
async function staleBooks(store: OwnStore, pcId: string, start: boolean): Promise<Kind[]> {
  const { taken } = await store.side(pcId)
  const stale: Kind[] = []
  for (const kind of KINDS) {
    const book = store.book(kind)
    const lacking = async () => {
      if (!(await book.hasPc(pcId))) return (await book.own()).entries
      return start ? book.forRun({ pcId, refused: new Set(), taken: new Set() }).book.due() : []
    }
    if ((await lacking().catch(() => [])).some((e) => taken.has(e.id))) stale.push(kind)
  }
  return stale
}

async function round(call: Call, store: OwnStore, pc: Pc, now: number): Promise<Result> {
  const res: Result = { sent: 0, refused: 0 }
  const start = state.pcId !== pc.pcId
  if (start) state = { pcId: pc.pcId, fails: 0, until: 0, stale: new Set() }
  for (const kind of await staleBooks(store, pc.pcId, start)) state.stale.add(kind)
  // Only a pause that can be one: the clock of the PC may have been ahead and set back.
  if (state.until > now && state.until - now <= PAUSE_MS) return res
  // The books also after a failed sending: part of it may have gone over.
  for (const step of [() => sendDue(call, store, pc, now, res), () => fetchBooks(call, store, pc)])
    try {
      await step()
    } catch (e) {
      const { message, gone } = e as Offline
      // Not even its hello was answered: nothing went out.
      if (gone) break
      if (message === 'unknown-op' || ++state.fails > 1) state.until = now + PAUSE_MS
    }
  return res
}

let running: { pcId: string; done: Promise<Result> } | null = null

/** One round at a time; a second call for the same PC meanwhile gets that round's result. `now`: the PC's clock (hello), in ms. */
export function transfer(call: Call, store: OwnStore, pc: Pc, now = Date.now()): Promise<Result> {
  if (running?.pcId === pc.pcId) return running.done
  const before = running?.done
  const mine = { pcId: pc.pcId, done: (async () => (await before, round(call, store, pc, now)))().finally(() => running === mine && (running = null)) }
  running = mine
  return mine.done
}
