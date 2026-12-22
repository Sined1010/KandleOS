import { Magnet, Redo2, Trash2, Undo2 } from 'lucide-react'
import { useEffect, useState, type ReactNode } from 'react'
import { CLICKS } from '../shared/drawings'
import { msg, t } from '../shared/i18n'
import { ON } from '../renderer/src/components/barLook'
import { BAR_NAME, deleteWithNote, ICON, NAME, stepBack, useCanStep } from '../renderer/src/components/DrawingToolbar'
import { groupOf, GROUPS, PHONE_BAR, shownTool, type GroupId } from '../renderer/src/lib/toolGroups'
import { drawingsKey, useStore, type Tool } from '../renderer/src/store/useStore'
import { ask } from './MessageBox'
import { useLongPress } from './useLongPress'

/** Names short enough for six tools side by side on a 360 px phone. */
const SHORT: Partial<Record<Tool, string>> = {
  hline: msg('Horizontal'),
  vline: msg('Vertikal'),
  channel: msg('Kanal'),
  elliott: msg('Impuls'),
  abc: msg('ABC'),
  triangle: msg('Dreieck'),
  sine: msg('Sinus')
}
const nameOf = (id: Tool): string => t(NAME[id])
/** A tool's full name and how many points it takes (the phone sets points with the ⊕ button). */
const fullName = (id: Exclude<Tool, 'cursor'>): string =>
  `${nameOf(id)} · ${CLICKS[id] === 1 ? t('1 Punkt') : t('{n} Punkte', { n: CLICKS[id] })}`

/** A tap picks, holding only shows the name. */
function ToolButton(p: { label: string; on: boolean; expanded?: boolean; className: string; onTap(): void; onHold(): void; children: ReactNode }) {
  const press = useLongPress(p.onHold, p.onTap)
  return (
    <button {...press} aria-label={p.label} aria-pressed={p.on} aria-expanded={p.expanded} className={p.className}>
      {p.children}
    </button>
  )
}

/**
 * Drawing tools along the bottom edge (thumb reach) while drawing. Related tools share a button (lib/toolGroups.ts):
 * a tap picks the group's last used tool and shows the whole group in the row above, until the chart is touched.
 */
export default function DrawTools() {
  const tool = useStore((s) => s.tool)
  const setTool = useStore((s) => s.setTool)
  const last = useStore((s) => s.toolLast)
  const count = useStore((s) => s.drawings[drawingsKey(s)]?.length ?? 0)
  const symbol = useStore((s) => s.symbol)
  const clearDrawings = useStore((s) => s.clearDrawings)
  const magnet = useStore((s) => s.magnet)
  const setMagnet = useStore((s) => s.setMagnet)
  const canUndo = useCanStep(false)
  const canRedo = useCanStep(true)
  const [open, setOpen] = useState<GroupId | null>(null)
  /** The name shown briefly above the tools; `n` plays the fade anew, also for the same name. */
  const [flash, setFlash] = useState({ n: 0, text: '' })
  const show = (text: string) => setFlash((f) => ({ n: f.n + 1, text }))
  useEffect(() => {
    if (!open) return
    const onDown = (e: PointerEvent) => !(e.target as Element).closest('.draw-tools') && setOpen(null)
    window.addEventListener('pointerdown', onDown, true)
    return () => window.removeEventListener('pointerdown', onDown, true)
  }, [open])
  // Only while one of its tools is chosen: a finished drawing or a tool switched off closes the row too.
  const group = GROUPS.find((g) => g.id === open && g.id === groupOf(tool))

  const pick = (id: Tool, g?: GroupId) => {
    setTool(id)
    setOpen(g ?? null)
    // A group's names stand in its row.
    show(g || id === 'cursor' ? '' : nameOf(id))
  }
  const icon = 'flex min-h-11 min-w-11 items-center justify-center rounded-lg text-slate-300 disabled:opacity-30'
  return (
    // Same 96 px as the low watchlist sheet it replaces, so the chart above keeps its size.
    <div
      className="mobile-chrome draw-tools fixed inset-x-0 bottom-0 z-30 border-t border-line bg-panel px-2 pt-1"
      style={{ height: 'calc(6rem + var(--sab, 0px))', paddingBottom: 'var(--sab, 0px)' }}
    >
      {flash.text && (
        <div
          key={flash.n}
          role="status"
          className="tool-flash pointer-events-none fixed inset-x-0 flex justify-center px-4"
          style={{ bottom: 'calc(6rem + var(--sab, 0px) + 0.5rem)' }}
        >
          <span className="rounded-lg border border-line bg-panel/95 px-3 py-1.5 text-sm text-white shadow-xl shadow-black/40">{flash.text}</span>
        </div>
      )}
      {group ? (
        <div className="flex gap-px pb-0.5" role="group" aria-label={t(group.label)}>
          {group.tools.map((id) => {
            const { Icon } = ICON[id]
            return (
              <ToolButton
                key={id}
                label={nameOf(id)}
                on={tool === id}
                onTap={() => pick(id, group.id)}
                onHold={() => id !== 'cursor' && show(fullName(id))}
                className={`flex h-11 min-w-11 flex-auto flex-col items-center justify-center gap-[3px] rounded-lg px-0.5 text-[11px] leading-tight ${tool === id ? ON : 'text-slate-300'}`}
              >
                <Icon size={18} aria-hidden />
                <span className="max-w-full truncate">{t(SHORT[id] ?? BAR_NAME[id] ?? NAME[id])}</span>
              </ToolButton>
            )
          })}
        </div>
      ) : (
        <div className="flex items-center justify-end gap-1 px-1 pb-0.5">
          <button onClick={() => stepBack()} disabled={!canUndo} aria-label={t('Rückgängig')} className={icon}>
            <Undo2 size={18} />
          </button>
          <button onClick={() => stepBack(true)} disabled={!canRedo} aria-label={t('Wiederholen')} className={icon}>
            <Redo2 size={18} />
          </button>
          <button
            onClick={() => setMagnet(!magnet)}
            aria-pressed={magnet}
            className={`flex min-h-11 items-center gap-1 rounded-lg px-3 text-xs ${magnet ? ON : 'text-muted'}`}
          >
            <Magnet size={14} />
            {t('Magnet')}
          </button>
          <button
            onClick={async () =>
              count &&
              (await ask(t('Alle {count} Zeichnungen für {symbol} löschen?', { count, symbol }), t('Löschen'), { danger: true })) &&
              deleteWithNote(clearDrawings, count)
            }
            disabled={!count}
            aria-label={t('Alle Zeichnungen löschen')}
            className="flex min-h-11 items-center gap-1 rounded-lg px-3 text-xs text-down disabled:opacity-30"
          >
            <Trash2 size={14} />
            {t('Alle')}
          </button>
        </div>
      )}
      <div className="flex gap-1.5" role="toolbar" aria-label={t('Zeichenwerkzeuge')}>
        {PHONE_BAR.map((s) => {
          const g = 'group' in s ? GROUPS.find((x) => x.id === s.group)! : undefined
          const id = 'group' in s ? shownTool(s.group, last) : s.tool
          const on = g ? groupOf(tool) === g.id : tool === id
          const { Icon } = ICON[id]
          return (
            <ToolButton
              key={g?.id ?? id}
              label={g ? `${t(g.label)}: ${nameOf(id)}` : nameOf(id)}
              on={on}
              expanded={g && group === g}
              onTap={() => (on ? pick('cursor') : pick(id, g?.id))}
              onHold={() => (g ? show(t(g.label)) : id !== 'cursor' && show(fullName(id)))}
              className={`relative flex h-11 min-w-0 flex-1 items-center justify-center rounded-xl ${on ? 'bg-brand text-white shadow-glow' : 'bg-bg text-slate-300'}`}
            >
              <Icon size={20} aria-hidden />
              {g && <span aria-hidden className="absolute bottom-[5px] right-[5px] border-b-[6px] border-l-[6px] border-b-current border-l-transparent opacity-60" />}
            </ToolButton>
          )
        })}
      </div>
    </div>
  )
}
