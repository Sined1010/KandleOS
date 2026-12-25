// For tests only: a crafted text of full length must not hold the window or the main process up.
import assert from 'node:assert/strict'

/** Runs it and gives its result; anything that takes quadratic time on such a text needs minutes. */
export function quick<T>(what: string, fn: () => T, maxMs = 5000): T {
  const at = performance.now()
  const r = fn()
  const ms = Math.round(performance.now() - at)
  assert.ok(ms < maxMs, `${what}: ${ms} ms`)
  return r
}
