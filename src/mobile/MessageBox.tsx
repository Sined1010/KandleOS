import { Sparkles } from 'lucide-react'
import { useState } from 'react'
import { create } from 'zustand'
import { t } from '../shared/i18n'
import { IS_MOBILE } from '../renderer/src/lib/platform'
import { createBackdrop } from './pressLogic'
import { useBack } from './useBack'

/** A message in KandleOS style instead of the grey system dialog (phone and PC); `ok` set = a question with Cancel. */
type Opts = { title?: string; danger?: boolean; /** Instead of "Cancel". */ cancel?: string }
/** `left`: closed without a button (back, Escape, a tap beside it, another box). */
type Answer = { yes: boolean; also: boolean; left?: true }
type Box = Opts & { text: string; ok?: string; also?: string; checked?: boolean; done(a: Answer): void }
const useBox = create<{ box: Box | null }>(() => ({ box: null }))

function show(box: Omit<Box, 'done'>): Promise<Answer> {
  // A box still open counts as cancelled.
  useBox.getState().box?.done({ yes: false, also: false, left: true })
  return new Promise((resolve) => useBox.setState({ box: { ...box, done: resolve } }))
}
/** Question with Cancel and `ok`; true when confirmed. `danger` paints `ok` red (deleting). */
export const ask = (text: string, ok: string, o: Opts = {}): Promise<boolean> => show({ text, ok, ...o }).then((a) => a.yes)
/** A question where "no" is an answer of its own; null when the user leaves it. */
export const askEither = (text: string, yes: string, no: string): Promise<boolean | null> => show({ text, ok: yes, cancel: no }).then((a) => (a.left ? null : a.yes))
/** The same with a box to tick for `also`, never ticked beforehand. */
export const askAlso = (text: string, ok: string, also: string, o: Opts = {}): Promise<Answer> => show({ text, ok, also, ...o })
/** Plain notice with one OK; resolves once it is closed. */
export const tell = (text: string, o: Opts = {}): Promise<unknown> => show({ text, ...o })

/** Rendered once by MobileApp and once by the PC's App (inside the fullscreen area, so it shows there too). */
export default function MessageBox() {
  const box = useBox((s) => s.box)
  const close = (yes: boolean, left?: true) => {
    useBox.setState({ box: null })
    box?.done({ yes, also: yes && !!box.checked, left })
  }
  const [backdrop] = useState(createBackdrop)
  useBack('message', !!box, () => close(false, true))
  if (!box) return null
  return (
    <div
      className="fixed inset-0 z-[70] flex items-center justify-center bg-black/60 px-4"
      onPointerDown={(e) => backdrop.down(e.target === e.currentTarget)}
      onClick={(e) => backdrop.click(e.target === e.currentTarget) && close(false, true)}
    >
      <div
        role="alertdialog"
        aria-modal="true"
        aria-label={box.title ?? box.text}
        // The dialog takes the focus (TalkBack reads it), not a button: no focus ring, no Enter that deletes.
        tabIndex={-1}
        // Not away from a box ticked by key.
        ref={(el) => void (el?.contains(document.activeElement) || el?.focus())}
        onClick={(e) => e.stopPropagation()}
        // Keys stay in the box like in a system dialog: Escape cancels only the box, Delete does not reach the chart.
        onKeyDown={(e) => {
          e.stopPropagation()
          if (e.key === 'Escape') close(false, true)
        }}
        className="w-full max-w-sm rounded-2xl border border-line bg-panel p-5 shadow-2xl shadow-black/50 outline-none"
      >
        {box.title && (
          <h2 className="mb-2 flex items-center gap-2 text-base font-semibold text-white">
            <span className="flex h-7 w-7 items-center justify-center rounded-lg bg-brand shadow-glow">
              <Sparkles size={15} className="text-white" />
            </span>
            {box.title}
          </h2>
        )}
        <p className={`leading-relaxed ${box.title ? 'text-sm text-slate-300' : 'text-base text-white'}`}>{box.text}</p>
        {box.also && (
          <label className="mt-4 flex min-h-11 cursor-pointer items-start gap-2 text-sm leading-relaxed text-slate-300">
            <input type="checkbox" checked={!!box.checked} onChange={(e) => useBox.setState({ box: { ...box, checked: e.target.checked } })} className="mt-1 shrink-0 accent-accent" />
            {box.also}
          </label>
        )}
        <div className="mt-5 flex flex-wrap justify-end gap-2">
          {box.ok && (
            <button type="button" onClick={() => close(false)} className={`min-h-11 rounded-xl px-4 py-2 text-base leading-tight text-muted ${IS_MOBILE ? '' : 'active:bg-line'}`}>
              {box.cancel ?? t('Abbrechen')}
            </button>
          )}
          <button
            type="button"
            onClick={() => close(true)}
            className={`min-h-11 rounded-xl px-5 py-2 text-base font-medium leading-tight text-white ${box.danger ? 'bg-down active:opacity-80' : 'bg-brand shadow-glow'}`}
          >
            {box.ok ?? 'OK'}
          </button>
        </div>
      </div>
    </div>
  )
}
