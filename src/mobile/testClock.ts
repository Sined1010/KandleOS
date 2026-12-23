// Tests only: made-up time for the phone link, whose sealing (WebCrypto) runs on real threads. The clock moves on only
// while none of it is under way; else a busy machine lets time limits run out during a sealing.
import type { TestContext } from 'node:test'

let sealing = 0
for (const name of ['importKey', 'encrypt', 'decrypt'] as const) {
  const real = (crypto.subtle[name] as (...a: unknown[]) => Promise<unknown>).bind(crypto.subtle)
  Object.defineProperty(crypto.subtle, name, {
    value: (...a: unknown[]) => {
      sealing++
      return real(...a).finally(() => sealing--)
    }
  })
}
/** Everything that waits for no timer has run: one turn of the event loop, and no sealing began or is left in it. */
const idle = async () => {
  do await new Promise((r) => setImmediate(r))
  while (sealing)
}

/** Made-up time until `p` ends, in ms; `ctx` has the mocked setTimeout. */
export async function msUntil(ctx: TestContext, p: Promise<unknown>): Promise<number> {
  let done = false
  void p.finally(() => (done = true)).catch(() => {})
  for (let ms = 0; ; ms += 100) {
    await idle()
    if (done || ms >= 600_000) return ms
    ctx.mock.timers.tick(100)
  }
}
