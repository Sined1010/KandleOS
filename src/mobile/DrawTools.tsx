import { ChevronUp, Magnet, Redo2, Trash2, Undo2 } from 'lucide-react'
import { useEffect, useState, type ReactNode } from 'react'
import { CLICKS } from '../shared/drawings'
import { msg, t } from '../shared/i18n'
import { ON } from '../renderer/src/components/barLook'
import { BAR_NAME, deleteWithNote, ICON, NAME, stepBack, useCanStep } from '../renderer/src/components/DrawingToolbar'
import { groupOf, GROUPS, PHONE_BAR, shownTool, TOOL_SECTIONS, type GroupId } from '../renderer/src/lib/toolGroups'
import { drawingsKey, useStore, type Tool } from '../renderer/src/store/useStore'
import { ask } from './MessageBox'
import Sheet from './Sheet'
import { useChartTap } from './useChartTap'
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

/** A tap acts, holding only shows the name. No plain onClick: Android drops the first one after a swipe (pressLogic.ts). */
function BarButton(p: { label: string; on?: boolean; expanded?: boolean; disabled?: boolean; className: string; onTap(): void; onHold(): void; children: ReactNode }) {
  const press = useLongPress(p.onHold, p.disabled ? undefined : p.onTap)
  return (
    <button {...press} disabled={p.disabled} aria-label={p.label} aria-pressed={p.on} aria-expanded={p.expanded} className={p.className}>
      {p.children}
    </button>
  )
}

/**
 * Drawing tools along the bottom edge (thumb reach) while drawing. Related tools share a button (lib/toolGroups.ts):
 * a tap picks the group's last used tool and shows the whole group in the row above, until the chart is touched.
 * Pulled up like the watchlist it replaces, the bar opens a panel with all tools.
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
  const [pos, setPos] = useState<'low' | 'full'>('low')
  /** The name shown briefly above the tools; `n` plays the fade anew, also for the same name. */
  const [flash, setFlash] = useState({ n: 0, text: '' })
  const show = (text: string) => setFlash((f) => ({ n: f.n + 1, text }))
  useEffect(() => {
    if (!open) return
    const onDown = (e: PointerEvent) => !(e.target as Element).closest('.draw-tools') && setOpen(null)
    window.addEventListener('pointerdown', onDown, true)
    return () => window.removeEventListener('pointerdown', onDown, true)
  }, [open])
  useChartTap(() => setPos('low'))
  // Only while one of its tools is chosen: a finished drawing or a tool switched off closes the row too.
  const group = GROUPS.find((g) => g.id === open && g.id === groupOf(tool))

  const pick = (id: Tool, g?: GroupId) => {
    setTool(id)
    setOpen(g ?? null)
    setPos('low')
    // A group's names stand in its row.
    show(g || id === 'cursor' ? '' : nameOf(id))
  }
  const icon = 'flex min-h-11 min-w-11 items-center justify-center rounded-lg text-slate-300 disabled:opacity-30'
  return (
    <>
      {flash.text && (
        <div
          key={flash.n}
          role="status"
          onAnimationEnd={() => show('')}
          className="tool-flash pointer-events-none fixed inset-x-0 z-40 flex justify-center px-4"
          style={{ bottom: 'calc(6rem + var(--sab, 0px) + 0.5rem)' }}
        >
          <span className="rounded-lg border border-line bg-panel/95 px-3 py-1.5 text-sm text-white shadow-xl shadow-black/40">{flash.text}</span>
        </div>
      )}
      {/* Low it is the same 96 px as the watchlist's sheet, so the chart above keeps its size. */}
      <Sheet
        // Open: border, grip and the row with undo; the tools' own row folds away, the panel shows them all.
        bar={52}
        className="draw-tools"
        pos={pos}
        // No half height: from below it opens fully, from above it closes.
        onPos={(p) => setPos(p === 'half' ? (pos === 'low' ? 'full' : 'low') : p)}
        head={
          <div className="px-2">
            {group && pos === 'low' ? (
              <div className="flex gap-px" role="group" aria-label={t(group.label)}>
                {group.tools.map((id) => {
                  const { Icon } = ICON[id]
                  return (
                    <BarButton
                      key={id}
                      label={nameOf(id)}
                      on={tool === id}
                      onTap={() => pick(id, group.id)}
                      onHold={() => id !== 'cursor' && show(fullName(id))}
                      className={`flex h-11 min-w-11 flex-auto flex-col items-center justify-center gap-[3px] rounded-lg bg-clip-content px-0.5 py-0.5 text-[11px] leading-tight ${tool === id ? ON : 'text-slate-300'}`}
                    >
                      <Icon size={18} aria-hidden />
                      <span className="max-w-full truncate">{t(SHORT[id] ?? BAR_NAME[id] ?? NAME[id])}</span>
                    </BarButton>
                  )
                })}
              </div>
            ) : (
              <div className="flex items-center justify-end gap-1 px-1">
                <BarButton
                  label={t('Alle Werkzeuge')}
                  expanded={pos === 'full'}
                  onTap={() => setPos(pos === 'low' ? 'full' : 'low')}
                  onHold={() => show(t('Alle Werkzeuge'))}
                  className="mr-auto flex h-11 min-w-11 items-center justify-center gap-0.5 text-slate-300"
                >
                  <ChevronUp size={24} className={pos === 'full' ? 'rotate-180' : ''} />
                </BarButton>
                <BarButton label={t('Rückgängig')} disabled={!canUndo} onTap={() => stepBack()} onHold={() => show(t('Rückgängig'))} className={icon}>
                  <Undo2 size={18} />
                </BarButton>
                <BarButton label={t('Wiederholen')} disabled={!canRedo} onTap={() => stepBack(true)} onHold={() => show(t('Wiederholen'))} className={icon}>
                  <Redo2 size={18} />
                </BarButton>
                <BarButton
                  label={t('Magnet')}
                  on={magnet}
                  onTap={() => setMagnet(!magnet)}
                  onHold={() => show(t('Magnet'))}
                  className={`flex min-h-11 items-center gap-1 rounded-lg px-3 text-xs ${magnet ? ON : 'text-muted'}`}
                >
                  <Magnet size={14} />
                  {t('Magnet')}
                </BarButton>
                <BarButton
                  label={t('Alle Zeichnungen löschen')}
                  disabled={!count}
                  onTap={async () => {
                    if (await ask(t('Alle {count} Zeichnungen für {symbol} löschen?', { count, symbol }), t('Löschen'), { danger: true })) deleteWithNote(clearDrawings, count)
                  }}
                  onHold={() => show(t('Alle Zeichnungen löschen'))}
                  className="flex min-h-11 items-center gap-1 rounded-lg px-3 text-xs text-down disabled:opacity-30"
                >
                  <Trash2 size={14} />
                  {t('Alle')}
                </BarButton>
              </div>
            )}
            <div
              className={`flex gap-1.5 transition-[height,opacity] duration-200 ease-out ${pos === 'full' ? 'h-0 overflow-hidden opacity-0' : 'h-11'}`}
              inert={pos === 'full'}
              role="toolbar"
              aria-label={t('Zeichenwerkzeuge')}
            >
              {PHONE_BAR.map((s) => {
                const g = 'group' in s ? GROUPS.find((x) => x.id === s.group)! : undefined
                const id = 'group' in s ? shownTool(s.group, last) : s.tool
                const on = g ? groupOf(tool) === g.id : tool === id
                const { Icon } = ICON[id]
                return (
                  <BarButton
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
                  </BarButton>
                )
              })}
            </div>
          </div>
        }
      >
        <div className="px-2 pb-3">
          {TOOL_SECTIONS.map((s) => (
            <section key={s.label} aria-label={t(s.label)}>
              <h3 className="px-1.5 pb-1 pt-2 text-[11px] uppercase tracking-wider text-muted">{t(s.label)}</h3>
              <div className="grid grid-cols-4 gap-1.5">
                {s.tools.map((id) => {
                  const { Icon } = ICON[id]
                  return (
                    <BarButton
                      key={id}
                      label={nameOf(id)}
                      on={tool === id}
                      onTap={() => pick(id)}
                      onHold={() => id !== 'cursor' && show(fullName(id))}
                      className={`flex min-h-14 min-w-0 flex-col items-center justify-center gap-1 rounded-xl px-1 text-center text-[11px] leading-tight ${tool === id ? ON : 'bg-bg text-slate-300'}`}
                    >
                      <Icon size={19} aria-hidden />
                      <span className="line-clamp-2 max-w-full">{t(BAR_NAME[id] ?? NAME[id])}</span>
                    </BarButton>
                  )
                })}
              </div>
            </section>
          ))}
        </div>
      </Sheet>
    </>
  )
}
