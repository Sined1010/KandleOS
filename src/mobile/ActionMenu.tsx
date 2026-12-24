import { Haptics, ImpactStyle } from '@capacitor/haptics'
import { Check, X, type LucideIcon } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { t } from '../shared/i18n'
import { createBackdrop } from './pressLogic'
import { useBack } from './useBack'

export interface ActionItem {
  label: string
  icon?: LucideIcon
  danger?: boolean
  disabled?: boolean
  /** One of a choice, and whether it is the chosen one. */
  on?: boolean
  onPick(): void
  /** Starts a group: a small heading (with a line above, except for the first group). */
  section?: string
  /** Shows an × at the end of the item (e.g. closing a tab); the menu stays open, its items follow the change. */
  onRemove?(): void
}

/**
 * A menu sliding up from the bottom: the phone's stand-in for right-click menus. Swiping it down closes it.
 * `aside`: small text at the right of the title; `quiet`: no buzz on opening (a long press opened it and buzzed already).
 */
export default function ActionMenu({ title, aside, items, quiet, onClose }: { title: string; aside?: string; items: ActionItem[]; quiet?: boolean; onClose(): void }) {
  useBack('action-menu', true, onClose)
  useEffect(() => {
    if (!quiet) void Haptics.impact({ style: ImpactStyle.Light }).catch(() => {})
  }, [])
  const [dy, setDy] = useState(0) // how far the finger pulled the menu down
  // The slide-up has run (or a pull cut it short): from then on only the inline transform moves the menu.
  const [risen, setRisen] = useState(false)
  const drag = useRef<{ y: number; t: number; on: boolean } | null>(null)
  const [backdrop] = useState(createBackdrop)
  const list = useRef<HTMLDivElement>(null)
  const [scrolls, setScrolls] = useState(false) // more items than fit: a phone on its side, many folders
  useEffect(() => {
    const el = list.current!
    const watch = new ResizeObserver(() => setScrolls(el.scrollHeight > el.clientHeight + 1))
    watch.observe(el)
    return () => watch.disconnect()
  }, [])
  const end = () => {
    drag.current = null
    setDy(0)
  }
  return (
    <div
      className="fade-in fixed inset-0 z-50 flex flex-col justify-end bg-black/50"
      onPointerDown={(e) => backdrop.down(e.target === e.currentTarget)}
      onClick={(e) => backdrop.click(e.target === e.currentTarget) && onClose()}
    >
      <div
        className={`${risen ? '' : 'sheet-up'} touch-none rounded-t-2xl border-t border-line bg-panel pb-[max(env(safe-area-inset-bottom),12px)] pt-2 shadow-2xl`}
        onAnimationEnd={(e) => e.target === e.currentTarget && setRisen(true)}
        style={{ transform: `translateY(${dy}px)`, transition: drag.current?.on ? 'none' : 'transform 180ms ease-out' }}
        onClick={(e) => e.stopPropagation()}
        onPointerDown={(e) => (drag.current = { y: e.clientY, t: e.timeStamp, on: false })}
        onPointerMove={(e) => {
          const d = drag.current
          if (!d) return
          const down = e.clientY - d.y
          // Only a real pull moves the menu, so a tap still picks an item.
          if (!d.on && down < 6) return
          if (!d.on) {
            d.on = true
            setRisen(true)
            e.currentTarget.setPointerCapture(e.pointerId)
          }
          setDy(Math.max(0, down))
        }}
        onPointerUp={(e) => {
          const d = drag.current
          if (!d?.on) return void (drag.current = null)
          const down = e.clientY - d.y
          // Pulled far enough, or flicked down faster than 0.5 px/ms.
          if (down > 80 || (e.timeStamp > d.t && down / (e.timeStamp - d.t) > 0.5)) {
            drag.current = null
            onClose()
          } else end()
        }}
        onPointerCancel={end}
        role="menu"
        aria-label={title}
      >
        <div className="mx-auto mb-2 h-1 w-10 rounded-full bg-brand opacity-60" />
        <div className="flex items-baseline gap-3 px-5 pb-2 text-xs text-muted">
          <p className="min-w-0 flex-1 truncate uppercase tracking-wider">{title}</p>
          {aside && <span className="shrink-0 font-semibold">{aside}</span>}
        </div>
        {/* The browser takes the finger in any scroll box unless told not to here: then a pull on an item moves the menu. */}
        <div ref={list} className={`max-h-[calc(100dvh-5rem)] overflow-y-auto ${scrolls ? 'touch-pan-y' : 'touch-none'}`}>
        {items.map((item, i) => (
          <div key={`${i}:${item.label}`}>
          {item.section && (
            <p className={`px-5 pb-1 pt-2 text-[11px] uppercase tracking-wider text-muted ${i > 0 ? 'mt-1 border-t border-line' : ''}`}>{item.section}</p>
          )}
          <div className="flex items-center">
            <button
              role={item.on === undefined ? 'menuitem' : 'menuitemradio'}
              aria-checked={item.on}
              disabled={item.disabled}
              onClick={() => {
                onClose()
                item.onPick()
              }}
              className={`flex min-h-12 min-w-0 flex-1 items-center gap-3 px-5 text-left text-base disabled:opacity-40 ${
                item.danger ? 'text-down' : item.on ? 'bg-accent/14 font-semibold text-accent-soft' : 'text-white'
              }`}
            >
              {item.icon && <item.icon size={18} aria-hidden className={`shrink-0 ${item.danger ? '' : 'text-muted'}`} />}
              <span className="truncate">{item.label}</span>
              {item.on && <Check size={18} aria-hidden className="ml-auto shrink-0" />}
            </button>
            {item.onRemove && (
              <button
                onClick={() => item.onRemove!()}
                aria-label={t('{name} schließen', { name: item.label })}
                className="mr-2 flex h-12 w-12 shrink-0 items-center justify-center text-muted active:text-white"
              >
                <X size={18} />
              </button>
            )}
          </div>
          </div>
        ))}
        </div>
      </div>
    </div>
  )
}
