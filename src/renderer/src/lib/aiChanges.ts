import { useEffect, useState } from 'react'

/** Counts what phones handed over while this is shown; as an effect's dependency it loads runs or the book again. */
export function useAiChanges(): number {
  const [n, setN] = useState(0)
  useEffect(() => window.api.analysis.onChanged(() => setN((x) => x + 1)), [])
  return n
}
