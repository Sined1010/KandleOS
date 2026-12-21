/** How long a built-in reader may find nothing before the fallback reads along. */
const SILENT_MS = 5000

/**
 * Reads a pairing code from the current camera frame. Some phones have the built-in reader but no service behind it
 * (no Google services): it fails, never finds anything or never answers, so the fallback then reads the frame.
 */
export function qrReader(builtIn: (() => Promise<string[]>) | null, fallback: () => string | null, now: () => number = Date.now, answerMs = 1000): () => Promise<string | null> {
  const start = now()
  let asked: Promise<string[] | null> | null = null
  let late = false
  // The code of an answer that came after its frame was given up on, and when.
  let kept: { code: string; at: number } | null = null
  const ours = (texts: (string | null)[]) => texts.find((x) => x?.startsWith('kandleos:')) ?? null
  return async () => {
    const slow = kept
    kept = null
    // Only a fresh one: after "scan again" it could be the old code.
    if (slow && now() - slow.at < answerMs) return slow.code
    if (builtIn) {
      // null: failed. Not dropped for good, as it also fails on a frame that is not ready yet.
      asked ??= builtIn()
        .catch(() => null)
        .then((texts) => {
          const code = late && texts && ours(texts)
          if (code) kept = { code, at: now() }
          asked = null
          late = false
          return texts
        })
      // Waited for once; while that answer is still out, the frames go to the fallback at once.
      const texts = late ? null : await Promise.race([asked, new Promise<null>((ok) => setTimeout(() => ok(null), answerMs))])
      late = !!asked
      const found = texts && ours(texts)
      if (found || (texts && now() - start < SILENT_MS)) return found
    }
    return ours([fallback()])
  }
}
