/** Calls `fn` at once, then at most every `ms`: calls in between end in one more. */
export function atMostEvery(ms: number, fn: () => void): () => void {
  let waiting = false
  let again = false
  const run = (): void => {
    again = false
    waiting = true
    setTimeout(() => {
      waiting = false
      if (again) run()
    }, ms)
    fn()
  }
  return () => (waiting ? void (again = true) : run())
}

/** Runs `fn` once at a time: calls meanwhile share the one run after it, which also sees what came in since that began. */
export function oneAtATime<T>(fn: () => Promise<T>): () => Promise<T> {
  let last: Promise<unknown> = Promise.resolve()
  let next: Promise<T> | null = null
  return () =>
    (next ??= last.then(() => {
      next = null
      const run = fn()
      last = run.catch(() => {})
      return run
    }))
}
