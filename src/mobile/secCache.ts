// The SEC answers cached in the app's files (sec/<key>.json); the file keeps its save time, as Files has no mtime.
// Not part of the outbox or any transfer to the PC. No Capacitor here, so tests can use memory files.
import type { SecCache } from '../data/sec/client.ts'
import { writeFileAtomic, type Files } from './storeFile.ts'

const file = (key: string) => `sec/${key}.json`

export function secCache(f: Files, now: () => number = Date.now): SecCache {
  return {
    async read(key) {
      try {
        const v = JSON.parse((await f.read(file(key))) ?? 'null') as { savedAt?: unknown; body?: unknown } | null
        return v && Number.isFinite(v.savedAt) && typeof v.body === 'string' ? { savedAt: v.savedAt as number, body: v.body } : null
      } catch {
        return null
      }
    },
    write: (key, body) => writeFileAtomic(f, file(key), JSON.stringify({ savedAt: now(), body }))
  }
}
