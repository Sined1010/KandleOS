import type { Indicators } from '../store/useStore'
import { THEME } from './theme.ts'

/** Each indicator's (main) line on the chart, in the chart's legend and in the phone's indicator menu. */
export const INDICATOR_COLOR: Record<Exclude<keyof Indicators, 'patterns'>, string> = {
  sma: '#f5c542',
  ema: '#42a5f5',
  ema3: '#26c6da',
  bb: '#9c6ade',
  squeeze: '#a5b4fc',
  vwap: '#e0e0e0',
  vp: '#22d3ee',
  supertrend: THEME.up,
  rsi: '#b388ff',
  macd: '#42a5f5',
  stoch: '#42a5f5',
  atr: '#b0bec5',
  // Pink, not amber: amber belongs to the AI forecast alone.
  adx: '#f472b6'
}
