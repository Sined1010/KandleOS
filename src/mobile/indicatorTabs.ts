import type { Indicators } from '../renderer/src/store/useStore'

export type IndicatorTab = 'all' | 'on' | 'chart' | 'below' | 'patterns'
export type IndicatorName = keyof Indicators

/**
 * The rows a tab shows, in the list's order (the patterns last). `kept`: what was on when the tab was opened; switched
 * off there it stays in "on", so nothing jumps under the finger.
 */
export function rowsOf(tab: IndicatorTab, names: IndicatorName[], below: (n: IndicatorName) => boolean, isOn: (n: IndicatorName) => boolean, kept: ReadonlySet<IndicatorName>): IndicatorName[] {
  switch (tab) {
    case 'all':
      return names
    case 'on':
      return names.filter((n) => isOn(n) || kept.has(n))
    case 'patterns':
      return names.filter((n) => n === 'patterns')
    default:
      return names.filter((n) => n !== 'patterns' && below(n) === (tab === 'below'))
  }
}
