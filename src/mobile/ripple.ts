/** A resting finger in a scrolling list waves after this long: by then it is no longer the start of a swipe. */
const REST_MS = 80
/** Same limit as the tap itself (pressLogic.ts). */
const MOVE_PX = 10

/**
 * When a touch makes a wave: at once, or with `wait` (lists that scroll) on lifting the finger or after 80 ms at rest;
 * never once it moved more than 10 px, which also stops a wave already running.
 */
export function createRipple(o: {
  show(): void
  stop(): void
  setTimer(fn: () => void, ms: number): number
  clearTimer(id: number): void
}) {
  let start: { x: number; y: number; shown: boolean; timer?: number } | null = null
  const clear = () => {
    if (start?.timer !== undefined) o.clearTimer(start.timer)
  }
  const show = () => {
    if (!start || start.shown) return
    start.shown = true
    o.show()
  }
  const cancel = () => {
    clear()
    if (start?.shown) o.stop()
    start = null
  }
  return {
    down(x: number, y: number, wait: boolean) {
      clear()
      start = { x, y, shown: false }
      if (wait) start.timer = o.setTimer(show, REST_MS)
      else show()
    },
    move(x: number, y: number) {
      if (start && Math.hypot(x - start.x, y - start.y) > MOVE_PX) cancel()
    },
    up() {
      clear()
      show()
      start = null
    },
    /** The browser takes the touch (scrolling). */
    cancel
  }
}

const scrolls = (el: Element | null): boolean =>
  !!el && (/auto|scroll/.test(getComputedStyle(el).overflowY) || scrolls(el.parentElement))

/**
 * A grey wave from the finger on everything that can be tapped: buttons (a smaller chip inside marked with data-flash
 * takes it instead) and elements marked with data-tap. Drawn by their ::after layer (mobile.css), no extra elements.
 * With "reduce motion" the layer only flashes, in CSS alone.
 */
export function watchTaps(doc: Document): void {
  let target: HTMLElement | null = null
  let at = { x: 0, y: 0 }
  let wave: Animation | undefined
  const ripple = createRipple({
    show: () => {
      if (!target) return
      const r = target.getBoundingClientRect()
      const x = at.x - r.left
      const y = at.y - r.top
      target.style.setProperty('--tap-x', `${x}px`)
      target.style.setProperty('--tap-y', `${y}px`)
      // To the farthest corner.
      const full = `${Math.ceil(Math.hypot(Math.max(x, r.width - x), Math.max(y, r.height - y)))}px`
      wave = target.animate(
        [
          { '--wave': '0px', opacity: 1 },
          { '--wave': full, opacity: 1, offset: 0.6 },
          { '--wave': full, opacity: 0 }
        ],
        { duration: 450, pseudoElement: '::after' }
      )
    },
    stop: () => wave?.cancel(),
    setTimer: (fn, ms) => window.setTimeout(fn, ms),
    clearTimer: (id) => clearTimeout(id)
  })
  // Captured at the document: before the tap's own handler can close or replace the element.
  const on = (type: 'pointerdown' | 'pointermove' | 'pointerup' | 'pointercancel', fn: (e: PointerEvent) => void) =>
    doc.addEventListener(type, (e) => e.isPrimary && fn(e), { capture: true, passive: true })
  on('pointerdown', (e) => {
    ripple.cancel()
    const el = e.target instanceof Element ? e.target.closest<HTMLElement>('button, [data-tap]') : null
    if (!el || el.matches(':disabled, [aria-disabled="true"]') || matchMedia('(prefers-reduced-motion: reduce)').matches) return
    target = el.querySelector<HTMLElement>(':scope > [data-flash]') ?? el
    at = { x: e.clientX, y: e.clientY }
    ripple.down(at.x, at.y, scrolls(el))
  })
  on('pointermove', (e) => ripple.move(e.clientX, e.clientY))
  on('pointerup', () => ripple.up())
  on('pointercancel', () => ripple.cancel())
}
