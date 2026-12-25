// The phone side of the PC link, without Capacitor (link.ts wires storage and the store): pairing and calls.
// The phone always asks, the PC only answers; every message is sealed with the device key (shared/link.ts).
import type { Http } from '../data/http.ts'
import { fromB64url, nextCtr, openEnvelope, sealEnvelope, type Body, type Envelope, type PairingCode, type SourceKeys } from '../shared/link.ts'

export interface Pairing {
  pcId: string
  pcName: string
  /** Last address that answered first. */
  addrs: string[]
  port: number
  deviceId: string
  /** base64url, 32 bytes. */
  key: string
  lastCtr: number
}

export interface LinkDeps {
  http: Http
  load(): Promise<Pairing | null>
  save(p: Pairing): Promise<void>
  /** The PC no longer knows this phone: clear the pairing and what came with it. */
  onRemoved(): Promise<void>
}

/**
 * Why an address did not work: no answer in time, no connection, or something answered that does not know the key (the
 * PC closes the connection without a word then, so this is a guess). `raw`: Android's own words, to look further.
 */
export interface Miss {
  addr: string
  why: 'silent' | 'unreachable' | 'code'
  raw: string
}
/** No address gave a valid answer. */
export class Offline extends Error {
  misses: Miss[]
  /** Not even a short question was answered: the PC is gone, not just slow. */
  gone = false
  constructor(misses: Miss[]) {
    super('offline')
    this.misses = misses
  }
}
/** The link's own codes: no PC, none that answered, or one too old to know the request; anything else is an error in the PC's words. */
export const noAnswer = (e: unknown): boolean => ['offline', 'not-paired', 'removed', 'unknown-op'].includes((e as Error).message)
// How Java reports a connection closed before the answer.
const CLOSED = /unexpected end of stream|connection reset|connection closed|EOFException/i
function missOf(addr: string, e: Error): Miss {
  const raw = String(e.cause || e.message)
  return { addr, why: e.name === 'TimeoutError' || e.message === 'timeout' ? 'silent' : CLOSED.test(raw) ? 'code' : 'unreachable', raw }
}

const TIMEOUT_MS = 4000
/** Above anything a PC sends (analyses of a symbol, the sync); whoever sits at a saved address could answer without end. */
const MAX_REPLY = 16 * 1024 * 1024
/** Of a hello or a pairing: a few lines, and a hello asks up to 8 addresses at the same time. */
const MAX_SHORT = 1024 * 1024
/** A hello asks the next address too when the one before has not answered by then. */
const STAGGER_MS = 300
// Connect and read time out on their own, but the read timer restarts with every byte: a host at a saved address that
// trickles its reply would hold the one call queue for ever. Both limits together are the most a reply may take.
export const deadline = <T>(p: Promise<T>, ms: number): Promise<T> =>
  new Promise((ok, fail) => {
    const id = setTimeout(() => fail(new Error('timeout')), ms)
    p.then(ok, fail).finally(() => clearTimeout(id))
  })
const url =(addr: string, port: number) => `http://${addr.includes(':') ? `[${addr}]` : addr}:${port}/k`

/**
 * `only`: the pcId this call is for; paired with another PC (or none) by the time it is its turn, it fails as not paired.
 * `before` runs right before the message goes out, after any wait in line; when it throws, nothing is sent.
 */
type Call = (op: string, args?: unknown, timeoutMs?: number, only?: string | null, before?: () => void) => Promise<unknown>
/**
 * Calls also tell whether the PC is there, so a PC that fell asleep since the last hello does not read as "model
 * missing" or "not set up". A call with its own time limit (a forecast) may just be slow: no answer to it says nothing,
 * unless the hello before it had none. `pcId`: a call that ends after the pairing changed says nothing about the new PC.
 */
export const watchReach = (call: Call, seen: (there: boolean) => void, pcId: () => unknown = () => null): Call => async (op, args, timeoutMs, only, before) => {
  const asked = pcId()
  const tell = (there: boolean) => pcId() === asked && seen(there)
  try {
    const res = await call(op, args, timeoutMs, only, before)
    tell(true)
    return res
  } catch (e) {
    if ((timeoutMs === undefined || (e as Offline).gone) && (e as Error).message === 'offline') tell(false)
    throw e
  }
}

export function createLinkClient(deps: LinkDeps) {
  /** Sends one sealed message to the first address that answers with a reply to exactly this message; none: Offline. */
  async function send(addrs: string[], port: number, key: Uint8Array<ArrayBuffer>, device: string, ctr: number, body: Record<string, unknown>, timeoutMs = TIMEOUT_MS) {
    const env = await sealEnvelope(key, device, { ctr, ...body }, 'req')
    const ask = async (addr: string): Promise<{ addr: string; body: Body } | Miss> => {
      let reply: unknown
      try {
        const res = deps
          .http(url(addr, port), { method: 'POST', body: JSON.stringify(env), headers: { 'Content-Type': 'application/json' }, timeoutMs, redirect: 'manual', maxBytes: body.op === 'hello' || body.op === 'pair' ? MAX_SHORT : MAX_REPLY })
          .then((r) => (r.ok ? r.json().catch(() => undefined) : undefined))
        reply = await deadline(res, 2 * timeoutMs)
      } catch (e) {
        return missOf(addr, e as Error)
      }
      // Anything not sealed with our key (another PC on an old address, a stranger) is not an answer.
      const opened = await openEnvelope(key, (reply ?? {}) as Envelope, ctr - 1, 'res')
      // Only the answer to this very message counts (same counter), never an old one. The PC does not count agents.job
      // (linkHandler.ts UNCOUNTED), so its counter may come again here: the op it answers must match too, if stamped
      // (a 1.0.1 PC stamps none).
      if (opened.ok && opened.body.ctr === ctr && (opened.body.op === undefined || opened.body.op === body.op)) return { addr, body: opened.body }
      return { addr, why: 'code', raw: '' }
    }
    if (body.op === 'hello') {
      // So a PC gone without a word is known after one time limit, not one per address. The PC takes the counter only once.
      let answered = false
      const tries = addrs.map(async (addr, i) => {
        if (i) await new Promise((ok) => setTimeout(ok, i * STAGGER_MS))
        const got = answered ? null : await ask(addr)
        if (!got || 'why' in got) throw got
        answered = true
        return got
      })
      return Promise.any(tries).catch((e: AggregateError) => {
        throw new Offline(e.errors)
      })
    }
    const misses: Miss[] = []
    for (const addr of addrs) {
      const got = await ask(addr)
      if (!('why' in got)) return got
      misses.push(got)
    }
    throw new Offline(misses)
  }

  // Raised first thing, synchronously, when the phone is unpaired or paired anew. Storage takes one job after another, so
  // what is saved right after a look at it comes before the removal; a pairing read earlier is never written back.
  let gen = 0

  // The long calls still waiting in line; each function makes one give up.
  const waiting = new Set<() => void>()

  /** `via`: ask only these addresses (learn); the one that answers goes in front like any other. */
  async function callNow(op: string, args?: unknown, timeoutMs?: number, only?: string | null, before?: () => void, via?: string[]): Promise<unknown> {
    const mine = gen
    const p = await deps.load()
    if (gen !== mine || !p || (only !== undefined && p.pcId !== only)) throw new Error('not-paired')
    before?.()
    const ctr = nextCtr(p.lastCtr)
    // Saved before sending: the app never uses a counter twice, even if it dies mid-request (the background check may
    // reuse one, see send).
    await deps.save({ ...p, lastCtr: ctr })
    // A long call goes only to the address that has just answered its hello (long), now the first one.
    const got = await send(via ?? (timeoutMs === undefined || op === 'hello' ? p.addrs : p.addrs.slice(0, 1)), p.port, fromB64url(p.key)!, p.deviceId, ctr, { op, args }, timeoutMs).catch(async (e) => {
      if (timeoutMs === undefined && !via && e instanceof Offline) {
        e.gone = true
        // The PC is gone: the long calls waiting for it end now, not behind the short ones, which are still sent (a
        // "cancel" must get there). Paired with another PC meanwhile: they are for that one.
        if ((await deps.load())?.deviceId === p.deviceId) for (const giveUp of [...waiting]) giveUp()
      }
      throw e
    })
    // Sealed with our own key, so it really is our PC saying it removed this phone.
    if (got.body.error === 'removed') {
      // Paired with another PC meanwhile: that pairing stays.
      if (gen === mine) await deps.onRemoved()
      throw new Error('removed')
    }
    if (got.addr !== p.addrs[0]) {
      // Read again: while a long call ran, the phone may have been unpaired or paired with another PC.
      const now = await deps.load()
      if (gen === mine && now?.deviceId === p.deviceId) await deps.save({ ...now, addrs: [got.addr, ...now.addrs.filter((a) => a !== got.addr)].slice(0, 8) })
    }
    if (typeof got.body.error === 'string') throw new Error(got.body.error)
    return got.body.res
  }

  // One call at a time: two at once would read the same counter, and the PC drops the later one as a replay.
  let queue: Promise<unknown> = Promise.resolve()
  const queued = (fn: () => Promise<unknown>) => {
    const run = queue.then(fn)
    queue = run.catch(() => {})
    return run
  }

  const long = (op: string, args: unknown, timeoutMs: number, only?: string | null, before?: () => void): Promise<unknown> =>
    new Promise((ok, fail) => {
      const giveUp = () => {
        waiting.delete(giveUp)
        fail(Object.assign(new Offline([]), { gone: true }))
      }
      waiting.add(giveUp)
      queued(async () => {
        // Given up while it waited: never sent.
        if (!waiting.delete(giveUp)) return
        // Before a long wait: is the PC there at all?
        await callNow('hello', undefined, undefined, only)
        return callNow(op, args, timeoutMs, only, before)
      }).then(ok, fail)
    })

  const pair = async (code: PairingCode, name: string): Promise<{ pairing: Pairing; keys: SourceKeys }> => {
    const key = fromB64url(code.key)!
    const got = await send(code.addrs, code.port, key, 'pair', nextCtr(0), { op: 'pair', name })
    const b = got.body
    if (typeof b.deviceId !== 'string' || fromB64url(String(b.deviceKey))?.length !== 32) throw new Offline([{ addr: got.addr, why: 'code', raw: '' }])
    const pairing: Pairing = {
      pcId: String(b.pcId),
      pcName: String(b.pcName),
      addrs: [got.addr, ...code.addrs.filter((a) => a !== got.addr)],
      port: code.port,
      deviceId: b.deviceId,
      key: String(b.deviceKey),
      lastCtr: 0
    }
    gen++
    await deps.save(pairing)
    return { pairing, keys: b.keys as SourceKeys }
  }
  /** New addresses of the paired PC (from an unchecked code): kept only if one answers sealed with the device key. */
  const learn = (addrs: string[]): Promise<unknown> => queued(() => callNow('hello', undefined, undefined, undefined, undefined, addrs))

  return {
    pair,
    /** Another number: the pairing read before is gone. */
    gen: () => gen,
    /** Before the pairing is removed from storage. */
    changed: () => void gen++,

    /**
     * A scanned or pasted code. Of the PC already paired: just its new addresses, or a new pairing if that PC removed
     * this phone. Of another PC: only once `other` says yes; of the first one: `first` (a code can come from anywhere).
     */
    async scan(code: PairingCode, name: string, o: { other(newPc: string, oldPc: string): Promise<boolean>; first(pc: string, addrs: string[]): Promise<boolean> }): Promise<{ keys: SourceKeys } | 'learned' | 'cancelled'> {
      const p = await deps.load()
      if (p?.pcId === code.pc) {
        try {
          await learn(code.addrs.slice(0, 8))
          return 'learned'
        } catch (e) {
          if (!/removed|not-paired/.test((e as Error).message)) throw e
        }
      } else if (!(await (p ? o.other(code.name, p.pcName) : o.first(code.name, code.addrs)))) return 'cancelled'
      gen++
      return { keys: (await pair(code, name)).keys }
    },

    /** `timeoutMs` per address: a forecast takes the PC far longer than a hello. */
    call: (op: string, args?: unknown, timeoutMs?: number, only?: string | null, before?: () => void): Promise<unknown> =>
      timeoutMs === undefined || op === 'hello' ? queued(() => callNow(op, args, timeoutMs, only, before)) : long(op, args, timeoutMs, only, before),
    learn
  }
}
