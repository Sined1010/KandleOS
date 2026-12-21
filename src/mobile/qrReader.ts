/** How long a built-in reader may find nothing before the fallback reads along. */
const SILENT_MS = 5000

/**
 * Reads a pairing code from the current camera frame. Some phones have the built-in reader but no service behind it
 * (no Google services): it fails, never finds anything or never answers, so the fallback then reads the frame.
 */
export function qrReader(builtIn: (() => Promise<string[]>) | null, fallback: () => string | null, now: () => number = Date.now, answerMs = 1000): () => Promise<string | null> {
  const start = now()
  let asked: Promise<string[] | null> | null = null
  const ours = (texts: (string | null)[]) => texts.find((x) => x?.startsWith('kandleos:')) ?? null
  return async () => {
    if (builtIn) {
      // null: failed. Not dropped for good, as it also fails on a frame that is not ready yet.
      asked ??= builtIn().catch(() => null).finally(() => (asked = null))
      const texts = await Promise.race([asked, new Promise<null>((ok) => setTimeout(() => ok(null), answerMs))])
      const found = texts && ours(texts)
      if (found || (texts && now() - start < SILENT_MS)) return found
    }
    return ours([fallback()])
  }
}
