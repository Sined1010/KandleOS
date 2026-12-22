/**
 * One sync at a time, and none during an import (mobile/backup.ts): an answer the page can no longer save leaves the PC a
 * step ahead, and the next sync would then take what the import brought back for unchanged and delete it again.
 */
export function createSyncGate<T>() {
  let running: Promise<T> | null = null
  let paused = false
  return {
    /** A second call while one runs waits for it. */
    run(sync: () => Promise<T>): Promise<T> {
      if (paused) return Promise.reject(new Error('importing'))
      return (running ??= sync().finally(() => (running = null)))
    },
    /** Resolves once a running sync has saved its answer or failed; returns what lets syncs start again. */
    async pause(): Promise<() => void> {
      paused = true
      await running?.catch(() => {})
      return () => void (paused = false)
    }
  }
}
