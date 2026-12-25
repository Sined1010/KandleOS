// What the window answers for a phone (sync; it holds the store): main only passes the request on and waits. During an
// import nothing is answered: the page no longer saves then, so the phone would hold a common base this PC never
// stored, and the next sync would join the old and the new state instead of carrying the import over.

export interface WindowCall {
  id: number
  op: string
  args: unknown
  device: string
}
type Answer = { ok: boolean; res?: unknown; error?: string }

const HOLD_MS = 60_000

/** `send`: false when there is no window. `paired`: asked again before the answer goes out. */
export function createWindowCalls(d: { send(m: WindowCall): boolean; blocked(): boolean; paired(device: string): boolean; timeoutMs?: number }) {
  let last = 0
  // The call each phone waits for, by its number; also past the time limit, as the window still has it to do then. Not for
  // ever: a call sent while the window loads is never answered.
  const open = new Map<string, { id: number; at: number }>()
  const free = (id: number) => {
    for (const [device, o] of open) if (o.id === id) open.delete(device)
  }
  const pending = new Map<number, (r: Answer) => void>()
  return {
    call: (op: string, args: unknown, device: string): Promise<unknown> =>
      new Promise((resolve, reject) => {
        if (d.blocked()) return reject(new Error('importing'))
        if (Date.now() - (open.get(device)?.at ?? 0) < HOLD_MS) return reject(new Error('busy'))
        const id = ++last
        if (!d.send({ id, op, args, device })) return reject(new Error('unknown-op'))
        open.set(device, { id, at: Date.now() })
        const timer = setTimeout(() => {
          pending.delete(id)
          reject(new Error('timeout'))
        }, d.timeoutMs ?? 10_000)
        pending.set(id, (r) => {
          clearTimeout(timer)
          if (d.blocked()) reject(new Error('importing'))
          else if (!d.paired(device)) reject(new Error('removed'))
          else if (r?.ok) resolve(r.res)
          else reject(new Error(r?.error ?? 'failed'))
        })
      }),
    reply(id: number, r: Answer): void {
      free(id)
      pending.get(id)?.(r)
      pending.delete(id)
    },
    /** The window loads anew: it answers nothing it was asked before. */
    reset(): void {
      open.clear()
      for (const done of pending.values()) done({ ok: false })
      pending.clear()
    }
  }
}
