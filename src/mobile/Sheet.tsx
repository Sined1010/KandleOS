import { Haptics, ImpactStyle } from '@capacitor/haptics'
import { useEffect, useLayoutEffect, useRef, useState, type PointerEvent, type ReactNode } from 'react'
import { sheetHeights, snapTo, type SheetPos } from './sheetSnap'
import { useBack } from './useBack'

/**
 * A panel pulled up from the bottom edge (like map apps). Dragged by its head, and by the list when half open
 * or when pulled down from the list's top; moved with transform only, so it follows the finger smoothly.
 * `bar`: the head is made of buttons, this many px high (with the grip) while the sheet is open. A pull may start on a
 * button, the grip has less room around it, and the sheet opens only as high as its content.
 * `panel`: a sheet that comes and goes (`low` tells the caller to close it). Its list scrolls half open too, so the
 * chart stays in sight, and a tap on the head does nothing. `page`: another one starts the list at its top.
 */
export default function Sheet({ pos, onPos, head, bar, panel, page, className = '', children }: { pos: SheetPos; onPos(p: SheetPos): void; head: ReactNode; bar?: number; panel?: boolean; page?: string; className?: string; children: ReactNode }) {
  const [vh, setVh] = useState(window.innerHeight)
  const [drag, setDrag] = useState<number | null>(null) // visible height while dragging
  const start = useRef({ y: 0, h: 0, t: 0, tap: false }) // tap: on the head, and the finger has stayed within 10 px
  const pending = useRef(0) // px the finger must move before the sheet follows (0: following or idle)
  const pendingDown = useRef(false)
  // The sheet follows the finger. Not read from `drag`: a quick flick can end before its first move is drawn, and would be lost.
  const following = useRef(false)
  const [atTop, setAtTop] = useState(true) // list scrolled to its start
  const roll = useRef({ t: 0, y: 0, fastAt: -1000 }) // the list's last scroll event (ms, position), and the last one of a fast roll
  useEffect(() => {
    const on = () => setVh(window.innerHeight)
    window.addEventListener('resize', on)
    return () => window.removeEventListener('resize', on)
  }, [])
  // Its own id: a panel opens on top of another open sheet, which keeps its back entry.
  useBack(panel ? 'panel' : 'sheet', pos !== 'low', () => onPos('low'))
  const scrolls = pos === 'full' || (!!panel && pos === 'half')

  const list = useRef<HTMLDivElement>(null)
  // The keyboard makes the app lower: once the panel has its new height, the field being typed in moves above the keyboard.
  useEffect(() => {
    const field = document.activeElement
    if (panel && field instanceof HTMLInputElement && list.current!.contains(field)) void field.scrollIntoView({ block: 'nearest' })
  }, [vh])
  useLayoutEffect(() => {
    if (page) list.current!.parentElement!.scrollTop = 0
  }, [page])
  const [listHeight, setListHeight] = useState(0)
  useLayoutEffect(() => {
    if (!bar) return
    // 0 while hidden (landscape): the last height stays.
    const measure = () => setListHeight((h) => list.current!.offsetHeight || h)
    measure()
    const seen = new ResizeObserver(measure)
    seen.observe(list.current!)
    return () => seen.disconnect()
  }, [bar])
  const content = bar && bar + listHeight
  const heights = sheetHeights(vh, content)
  const full = heights.full
  // The keyboard resizes the app: a bar stays at the bottom edge instead of gliding there.
  const lastFull = useRef(full)
  const resized = !!bar && lastFull.current !== full
  useEffect(() => {
    lastFull.current = full
  }, [full])
  const shown = drag ?? heights[pos]
  const settle = (p: SheetPos) => {
    // Only the watchlist buzzes, not the drawing bar and the indicator menu (the user's wish).
    if (p !== pos && !bar && !panel) void Haptics.impact({ style: ImpactStyle.Light }).catch(() => {})
    onPos(p)
  }

  /** Finger down on the sheet; with `wait` px the sheet only follows once the finger has moved that far
   *  (`downOnly`: and only downwards; the list scrolls the other way). */
  const down = (e: PointerEvent<HTMLElement>, wait: number, downOnly = false) => {
    start.current = { y: e.clientY, h: heights[pos], t: e.timeStamp, tap: !wait }
    pending.current = wait
    pendingDown.current = downOnly
    following.current = !wait
    if (wait) return
    e.currentTarget.setPointerCapture(e.pointerId)
    setDrag(heights[pos])
  }
  const heightAt = (y: number) => Math.min(full, Math.max(heights.low, start.current.h + start.current.y - y))
  const follow = {
    onPointerMove: (e: PointerEvent<HTMLElement>) => {
      const s = start.current
      const moved = e.clientY - s.y
      if (Math.abs(moved) > 10) s.tap = false
      if (pending.current && (pendingDown.current ? moved : Math.abs(moved)) >= pending.current) {
        pending.current = 0
        following.current = true
        e.currentTarget.setPointerCapture(e.pointerId)
        setDrag(s.h)
        return
      }
      if (following.current) setDrag(heightAt(e.clientY))
    },
    onPointerUp: (e: PointerEvent<HTMLElement>) => {
      pending.current = 0
      // A second finger may have ended the pull: glide back instead of staying halfway.
      if (!following.current) return setDrag(null)
      following.current = false
      const s = start.current
      // Average speed of the whole drag (px/ms, up positive).
      const v = e.timeStamp > s.t ? (s.y - e.clientY) / (e.timeStamp - s.t) : 0
      // A tap on the head toggles between low and half; a pull never is one: pulled back, the sheet stays.
      if (!bar && !panel && s.tap && Math.abs(s.y - e.clientY) < 6) settle(pos === 'low' ? 'half' : 'low')
      else settle(snapTo(heightAt(e.clientY), v, vh, content))
      setDrag(null)
    },
    onPointerCancel: () => {
      pending.current = 0
      following.current = false
      setDrag(null)
    }
  }

  return (
    <div
      className={`mobile-chrome fixed inset-x-0 bottom-0 z-30 flex flex-col rounded-t-2xl border-t border-line bg-panel shadow-[0_-8px_24px_rgba(0,0,0,0.5)] ${className}`}
      style={{
        // Taller by the gesture bar: low, the sheet starts right where the chart ends; open, it reaches the bottom edge.
        height: `calc(${full}px + var(--sab, 0px))`,
        transform: `translateY(${full - shown}px)`,
        transition: drag === null && !resized ? 'transform 220ms cubic-bezier(.2,.8,.2,1)' : 'none',
        paddingBottom: 'var(--sab, 0px)'
      }}
    >
      <div
        className="shrink-0 touch-none"
        onPointerDown={(e) => {
          // Buttons cancel their tap and long press after 10 px, before the sheet takes the finger.
          if (bar) return down(e, 12)
          // A search hit is no tap on the sheet either: it folds the sheet itself and would open it again.
          if ((e.target as HTMLElement).closest('button, [role="option"]')) return
          // The search field fills most of the low sheet: a tap must still focus it, so a drag
          // only starts there once the finger has moved.
          down(e, (e.target as HTMLElement).closest('input') ? 6 : 0)
        }}
        {...follow}
      >
        <div className={`mx-auto h-[5px] w-14 rounded-full bg-brand shadow-[0_0_10px_-2px_var(--color-brand-to)] ${bar ? 'my-px' : 'mb-1 mt-2'}`} />
        {head}
      </div>
      <div
        className="min-h-0 flex-1 overflow-y-auto overscroll-contain"
        // Half open, the list moves the whole sheet (up: fully open). Fully open it scrolls; scrolled to the
        // top, only scrolling down stays with the list (pan-down), so a pull downwards moves the sheet.
        style={{
          touchAction: scrolls ? (atTop ? 'pan-down' : undefined) : pos === 'half' ? 'none' : undefined,
          // Half open, a panel's lower part lies below the screen: room to scroll its last rows up, also for scrollIntoView.
          ...(panel && { paddingBottom: full - heights[pos], scrollPaddingBottom: full - heights[pos] }),
          // Folded, the gesture bar's strip would show the first folder; the list appears once the sheet moves.
          visibility: pos === 'low' && drag === null ? 'hidden' : undefined
        }}
        onScroll={(e) => {
          const y = e.currentTarget.scrollTop
          const { t, y: from, fastAt } = roll.current
          const fast = Math.abs(y - from) > 0.4 * (e.timeStamp - t) // px per ms
          roll.current = { t: e.timeStamp, y, fastAt: fast ? e.timeStamp : fastAt }
          setAtTop(y <= 0)
        }}
        // A finger that stops a panel's fast rolling list is no tap: what it lands on would switch. While the list rolls out
        // slowly, the finger aims already and the tap counts.
        onPointerDownCapture={(e) => panel && e.timeStamp - roll.current.fastAt < 50 && e.stopPropagation()}
        onPointerDown={(e) => {
          if ((e.target as HTMLElement).closest('[data-grip]')) return
          // 12 px: rows cancel their tap and long press after 10 px, before the sheet takes the finger.
          if (scrolls) atTop && down(e, 12, true)
          else if (pos === 'half') down(e, 12)
        }}
        {...follow}
      >
        <div ref={list}>{children}</div>
      </div>
    </div>
  )
}
