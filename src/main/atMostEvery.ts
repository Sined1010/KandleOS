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
