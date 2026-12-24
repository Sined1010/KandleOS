// What the phone shows of its analyses and its decision book: its own and the paired PC's as one, the same whether the PC is
// on or off, as every answer of the PC is kept as a copy. No Capacitor here (api.ts wires it).
import { checkImported, FOLDER_ID_RE, type NewAnalysis } from '../main/analysisRun.ts'
import type { BookKind, BookView } from '../shared/analysis/book.ts'
import { t } from '../shared/i18n.ts'
import { SYMBOL_RE, symbolFolder } from '../shared/types.ts'
import { deadline, noAnswer } from './linkClient.ts'
import { checkBook, type PcSide } from './ownBook.ts'
import { bookViewOf, openStock, ownBook, ownGiveUp, ownSettle, type OwnOpts } from './ownRun.ts'
import { keyOf, LIST_MAX, type OwnStore } from './ownStore.ts'
import type { Call } from './remote.ts'

const PAIR_WAIT_MS = 15_000
const UNPAIRED: PcSide = { pcId: null, refused: new Set(), taken: new Set() }

export function createAnalysisView(d: { store: OwnStore; opts(): Promise<OwnOpts>; pc: Call; pcId(): string | null; pcReady(): boolean }) {
  /**
   * An answer of the PC that is still the paired one. `take` must hand it to the store before it awaits anything: a change of
   * PC sets the new id first and clears the copies behind it, so a late answer of the old PC never stays.
   */
  async function fresh<T>(op: string, args: unknown, ms: number, take: (answer: unknown, pcId: string) => Promise<T>): Promise<T> {
    const pcId = d.pcId()
    if (pcId === null || !d.pcReady()) throw new Error('offline')
    const answer = await d.pc(op, args, ms)
    if (d.pcId() !== pcId) throw new Error('offline')
    return take(answer, pcId)
  }

  /** Own and PC runs of one key, newest first. Empty means there are none: when that is not sure, it throws. */
  async function joined(key: string, op: string, arg: string): Promise<NewAnalysis[]> {
    const errors: unknown[] = []
    const failed = (e: unknown): NewAnalysis[] => (errors.push(e), [])
    let theirs = await fresh(op, arg, 15_000, async (v, pcId) => {
      const runs = Array.isArray(v) ? v.map(checkImported).filter((a): a is NewAnalysis => a !== null && keyOf(a) === key) : []
      if (!Array.isArray(v) || (v.length && !runs.length)) throw new Error(t('Dein PC hat nicht richtig geantwortet.'))
      // A full disk must not hide what the PC just sent.
      return d.store.setPcRuns(pcId, key, runs).catch(() => runs)
    }).catch(failed)
    const pcId = d.pcId()
    // A PC app before 1.2 has no such runs, and a phone without a PC misses none.
    if (pcId === null || (errors[0] as Error | undefined)?.message === 'unknown-op') errors.length = 0
    if (pcId !== null && !theirs.length) theirs = await d.store.pcRuns(pcId, key).catch(failed)
    const own = await d.store.list(key).catch(failed)
    const atPc = new Set(theirs.map((a) => a.id))
    const ids = new Set(own.map((a) => a.id))
    const all = [...own, ...theirs.filter((a) => !ids.has(a.id))].map((a) => ({ ...a, atPc: atPc.has(a.id) }))
    if (!all.length && errors.length) throw errors[0]
    return all.sort((x, y) => (x.id < y.id ? 1 : -1)).slice(0, LIST_MAX)
  }

  async function bookBy(op: 'analysis.book' | 'analysis.settle', ms: number, kind: BookKind): Promise<BookView> {
    if (kind === 'replay')
      return fresh(op, kind, ms, async (v) => bookViewOf(await d.opts(), await checkBook(v, kind))).catch((e) => {
        throw noAnswer(e) ? new Error(t('Nur mit dem PC möglich')) : e
      })
    const book = d.store.book(kind)
    const asked = await d.store.side(d.pcId())
    const error = await fresh(op, kind, ms, (v, pcId) => d.store.takeBook(kind, pcId, v, asked)).then(() => null, (e: Error) => e)
    // Then the entries the PC does not have.
    const view = await (op === 'analysis.settle' ? ownSettle : ownBook)(await d.opts(), kind)
    const pcId = d.pcId()
    return error && error.message !== 'unknown-op' && pcId !== null && !(await book.hasPc(pcId)) ? { ...view, noPc: true } : view
  }

  return {
    // The names become file paths.
    list: async (symbol: string): Promise<NewAnalysis[]> => (SYMBOL_RE.test(symbol) ? joined(symbolFolder(symbol), 'analysis.list', symbol) : []),
    listFolder: async (id: string): Promise<NewAnalysis[]> => (FOLDER_ID_RE.test(id) ? joined(`_folder-${id}`, 'analysis.listFolder', id) : []),
    book: (kind: BookKind): Promise<BookView> => bookBy('analysis.book', 15_000, kind),
    settle: (kind: BookKind): Promise<BookView> => bookBy('analysis.settle', 60_000, kind),
    giveUp: async (kind: BookKind, id: string): Promise<boolean> => {
      if (kind !== 'replay' && (await d.store.book(kind).mine(id, await (await d.opts()).side()))) return ownGiveUp(d.store, kind, id)
      const done = await fresh('analysis.giveUp', { kind, id }, 15_000, async (v) => v === true).catch((e) => {
        throw noAnswer(e) ? new Error(t('PC nicht erreichbar')) : e
      })
      // Noted here too: only the phone's own give-ups are kept without the PC (ownBook.ts keep), and with them a lesson about them.
      if (done && kind !== 'replay') await ownGiveUp(d.store, kind, id).catch(() => false)
      return done
    },
    /**
     * The PC's stock keys come and go with the pairing: settles before that what is due (no lessons), then counts the open
     * stock entries. As if unpaired already: what the old PC left open is the phone's again after it.
     */
    beforePairing: async (): Promise<number> => {
      let late = false
      const o: OwnOpts = { ...(await d.opts()), side: async () => UNPAIRED, cancelled: () => late }
      await deadline(Promise.all([ownSettle(o, 'live'), ownSettle(o, 'test')]), PAIR_WAIT_MS).catch(() => (late = true))
      return openStock(o)
    }
  }
}
