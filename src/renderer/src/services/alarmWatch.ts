// Price alarms on the PC: checked while KandleOS runs (also hidden in the notification area), reported as a system
// notification. The rule is lib/alarmCore.ts, shared with the phone; alarms sync between both (shared/sync.ts).
import { alarmClock, alarmQuote, isArmed, type Alarm } from '../../../shared/alarms'
import { t } from '../../../shared/i18n'
import { barLag, planAlarm } from '../../../mobile/alarmPlan'
// Computed for KandleOS, no third-party sound: 261.63 Hz, 0.16 s later 392 Hz, each with fading 2nd to 4th overtones.
import alarmTone from '../assets/alarm.wav'
import { createAlarmWatch, type AlarmNote } from '../lib/alarmCore'
import { createAlarmSound } from '../lib/alarmSound'
import { formatPrice } from '../lib/format'
import { knotsFor, lineLabel } from '../lib/lineAlarms'
import { fetchCandles } from './marketData'
import { useQuotes, useStore } from '../store/useStore'

/** Notification title: the price reached, or which line was touched. */
export function alarmTitle(a: Alarm): string {
  const { names, drawings } = useStore.getState()
  const name = names[a.symbol] ?? a.symbol
  return a.line ? t('{name} · {line} berührt', { name, line: lineLabel(a, drawings) }) : t('{name} hat {price} erreicht', { name, price: formatPrice(a.price) })
}

/**
 * Notification text: for a line, the price where it was touched (`price` given = a template for Android); for a box,
 * whether its entry was never touched or target and stop fell in one bar.
 */
export function alarmBody(a: Alarm, price?: string, note?: AlarmNote): string {
  if (!a.line) return t('Kurs-Alarm von KandleOS')
  const p = price ?? formatPrice(a.triggeredPrice ?? a.price)
  if (note === 'no-entry' && a.box) return t('bei {price} · Einstieg {entry} wurde vorher nicht erreicht', { price: p, entry: formatPrice(a.box.entry) })
  if (note === 'same-bar') return t('bei {price} · Ziel und Stop in derselben Kerze', { price: p })
  return t('bei {price}', { price: p })
}

/** The alarm sound once. No audio device or a failed load: the notification alone has to do. */
export function playAlarmTone(): void {
  new Audio(alarmTone).play().catch(() => {})
}

/** Where an alarm's price comes from, by the settings now. */
export const alarmPlan = (a: Alarm, alpacaKeys: boolean) => {
  const s = useStore.getState()
  return planAlarm(a, { stockSource: s.stockSource, yahooExtra: s.yahooExtra, alpacaKeys })
}
/** What the watch on the PC and the one on the phone share; how to notify and what to collect is their own. */
export const watchBase = (plan: (a: Alarm) => ReturnType<typeof planAlarm>) => ({
  alarms: () => useStore.getState().alarms,
  update: (fn: (alarms: Alarm[]) => Alarm[]) => useStore.setState((s) => ({ alarms: fn(s.alarms) })),
  checkable: (a: Alarm) => !('skip' in plan(a)),
  lag: (a: Alarm) => {
    const p = plan(a)
    return 'skip' in p ? 0 : barLag(p.source)
  },
  loadBars: (symbol: string, from: number) => fetchCandles(symbol, '5m', useStore.getState().finnhubKey, false, undefined, from, true),
  knotsFor: (a: Alarm, now: number) => knotsFor(a, useStore.getState().drawings, now)
})

const CATCH_UP_MS = 5 * 60 * 1000

/** Live prices against the armed alarms, and a catch-up over the last bars at start and every 5 minutes. */
export function startPcAlarmWatch(): () => void {
  let alpacaKeys = false
  const ring = createAlarmSound(playAlarmTone, () => performance.now())
  const watch = createAlarmWatch({
    ...watchBase((a) => alarmPlan(a, alpacaKeys)),
    // Always without the system's sound (as far as main/tray.ts can): KandleOS rings itself, and off means silent.
    notify: async (a, note) => {
      window.api.notify(alarmTitle(a), alarmBody(a, undefined, note), true)
      if (useStore.getState().alarmSound) ring()
    },
    collect: async () => {}
  })
  const off = useQuotes.subscribe((q) => {
    for (const sym of new Set(useStore.getState().alarms.filter(isArmed).map((a) => a.symbol))) {
      const quote = alarmQuote(q.quotes[sym])
      if (quote) void watch.onPrice(sym, quote.price, alarmClock(quote))
    }
  })
  const catchUp = async () => {
    alpacaKeys = await window.api.alpacaHasKeys()
    await watch.catchUp()
  }
  void catchUp()
  const id = setInterval(() => void catchUp(), CATCH_UP_MS)
  return () => {
    off()
    clearInterval(id)
  }
}
