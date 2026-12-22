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

/** `send`: false when there is no window. */
export function createWindowCalls(d: { send(m: WindowCall): boolean; blocked(): boolean; timeoutMs?: number }) {
  let last = 0
  const pending = new Map<number, (r: Answer) => void>()
  return {
    call: (op: string, args: unknown, device: string): Promise<unknown> =>
      new Promise((resolve, reject) => {
        if (d.blocked()) return reject(new Error('importing'))
        const id = ++last
        if (!d.send({ id, op, args, device })) return reject(new Error('unknown-op'))
        const timer = setTimeout(() => {
          pending.delete(id)
          reject(new Error('timeout'))
        }, d.timeoutMs ?? 10_000)
        pending.set(id, (r) => {
          clearTimeout(timer)
          if (d.blocked()) reject(new Error('importing'))
          else if (r?.ok) resolve(r.res)
          else reject(new Error(r?.error ?? 'failed'))
        })
      }),
    reply(id: number, r: Answer): void {
      pending.get(id)?.(r)
      pending.delete(id)
    }
  }
}
