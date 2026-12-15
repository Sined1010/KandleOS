// The list of similar companies before a run (state of the picker): the automatic one and the user's changes to it.
import { t } from '../i18n.ts'
import { fixed } from '../../renderer/src/lib/format.ts'
import { SYMBOL_RE } from '../types.ts'
import { isGap, type Gap } from './asof.ts'
import { secEligible } from './coverage.ts'
import { PEERS } from './peers.ts'

/** `auto` is empty after a gap in the search; lists are compared without order. */
export type PeerList = { symbol: string; auto: string[]; list: string[] }
/** What the picker shows; sizes in words come from `ratio`. */
export type PeerPreview = { level: 4 | 3; peers: { symbol: string; name: string; ratio: number }[] }

const same = (a: string[], b: string[]): boolean => a.length === b.length && a.every((s) => b.includes(s))

/** The rules of checkRunRequest, said to the user one by one. */
export function addPeer(l: PeerList, input: string): PeerList | { error: string } {
  const symbol = input.trim().toUpperCase()
  if (!SYMBOL_RE.test(symbol)) return { error: t('Ungültiges Symbol: {symbol}', { symbol: input.trim() }) }
  if (!secEligible(symbol)) return { error: t('Firmendaten nur für Firmen mit US-Börsenmeldung (SEC)') }
  if (symbol === l.symbol) return { error: t('Das ist die Firma selbst') }
  if (l.list.includes(symbol)) return { error: t('Schon in der Liste') }
  if (l.list.length >= PEERS.max) return { error: t('Höchstens {n} Firmen', { n: fixed(PEERS.max, 0) }) }
  return { ...l, list: [...l.list, symbol] }
}

export const removePeer = (l: PeerList, symbol: string): PeerList => ({ ...l, list: l.list.filter((s) => s !== symbol) })

/** undefined while the list is the automatic one (or belongs to another value): the run then picks itself. */
export function peersFor(l: PeerList | null, symbol: string): string[] | undefined {
  return l && l.symbol === symbol && !same(l.list, l.auto) ? l.list : undefined
}

export function listBlocked(l: PeerList | null, symbol: string): boolean {
  const p = peersFor(l, symbol)
  return !!p && (p.length < PEERS.min || p.length > PEERS.max)
}

/** A search answer from the PC or the phone's link is foreign input: what does not fit is a gap, never a crash. */
export function checkPreview(v: unknown): PeerPreview | Gap {
  const r = v as { level?: unknown; peers?: unknown } | null
  if (isGap(v)) return { what: String((v as Gap).what), reason: String((v as Gap).reason) }
  const ok =
    !!r &&
    (r.level === 4 || r.level === 3) &&
    Array.isArray(r.peers) &&
    r.peers.length <= PEERS.max &&
    new Set(r.peers.map((p) => p?.symbol)).size === r.peers.length &&
    r.peers.every((p) => !!p && typeof p.symbol === 'string' && SYMBOL_RE.test(p.symbol) && typeof p.name === 'string' && typeof p.ratio === 'number' && Number.isFinite(p.ratio))
  return ok ? { level: r.level as 4 | 3, peers: (r.peers as PeerPreview['peers']).map((p) => ({ symbol: p.symbol, name: p.name, ratio: p.ratio })) } : { what: t('Ähnliche Firmen'), reason: t('Quelle hat nicht geantwortet') }
}
