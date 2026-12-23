/** What the KI button (PC and phone) stands for; chosen in its menu or, on the PC, in the switcher under it. */
export type AiMode = 'forecast' | 'analysis'

/** From a file: anything unknown means the forecast. */
export const aiModeOf = (v: unknown): AiMode => (v === 'analysis' ? 'analysis' : 'forecast')

/**
 * What a tap does (null: nothing now) and which forecast state the button shows. Set to the analysis it shows none.
 * `noPc`: a phone without a paired PC, which cannot forecast: the tap opens the menu.
 */
export function kiButton(
  mode: AiMode,
  state: 'idle' | 'loading' | 'shown' | 'error',
  tooFewCandles: boolean,
  noPc = false
): { tap: 'analysis' | 'menu' | 'start' | 'off' | null; shown: boolean; loading: boolean } {
  if (mode === 'analysis') return { tap: 'analysis', shown: false, loading: false }
  const shown = state === 'shown'
  const loading = state === 'loading'
  if (noPc && !shown) return { tap: 'menu', shown, loading }
  return { tap: loading || tooFewCandles ? null : shown ? 'off' : 'start', shown, loading }
}
