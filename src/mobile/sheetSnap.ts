export type SheetPos = 'low' | 'half' | 'full'
const ORDER: SheetPos[] = ['low', 'half', 'full']

/**
 * Visible sheet height per position: low shows the grip and the search field. With `content` (a sheet as high as what
 * it holds) full is no higher than that, and half lies in the middle.
 */
export function sheetHeights(viewport: number, content?: number): Record<SheetPos, number> {
  const low = 96
  const most = Math.round(viewport * 0.9)
  if (content === undefined) return { low, half: Math.round(viewport / 2), full: most }
  const full = Math.min(most, content)
  return { low, half: Math.round((low + full) / 2), full }
}

/** Where a released sheet settles; a quick flick (|v| > 0.5 px/ms, up positive) moves on in its direction. */
export function snapTo(height: number, velocity: number, viewport: number, content?: number): SheetPos {
  const h = sheetHeights(viewport, content)
  if (velocity > 0.5) return ORDER.find((p) => h[p] > height) ?? 'full'
  if (velocity < -0.5) return [...ORDER].reverse().find((p) => h[p] < height) ?? 'low'
  return ORDER.reduce((best, p) => (Math.abs(h[p] - height) < Math.abs(h[best] - height) ? p : best))
}
