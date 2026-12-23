import { create } from 'zustand'
import { msg, t } from '../shared/i18n.ts'

// Kept tiny: the panel and the settings import this file, never ownRun.ts (that would pull the analysis into the PC window).

/** The providers the phone may ask itself: cloud only, never a local server. */
export type CloudProvider = 'anthropic' | 'openai' | 'google' | 'deepseek' | 'qwen'
export const CLOUD: CloudProvider[] = ['anthropic', 'openai', 'google', 'deepseek', 'qwen']

/** Where an AI analysis runs: on the paired PC, on this phone, or nowhere. */
export type Route = 'pc' | 'own' | 'none'

/** The way the panel shows, and whether the paired PC's app is too old for this analysis; set only by analysis.available() (api.ts). */
export const useAiRoute = create<{ route: Route; pcOld: boolean }>(() => ({ route: 'none', pcOld: false }))

export const PC_OLD = msg('Dein PC kennt diese Analyse noch nicht. Bitte KandleOS am PC aktualisieren.')

/** The PC when it offers the analysis; else this phone, but only in a debug build. */
export async function chooseRoute(pcOnline: boolean, pcOffers: () => Promise<boolean>, own: () => Promise<boolean>): Promise<Route> {
  if (pcOnline && (await pcOffers().then((r) => r === true, () => false))) return 'pc'
  return (await own().then((r) => r === true, () => false)) ? 'own' : 'none'
}

/** The way a run takes: always the one `shown` at the click, so a run shown as "on your PC" never becomes a paid run here. */
export function runPath(route: Route, pcOff: boolean, pcOld: boolean, shown: Route): 'pc' | 'own' | Error {
  if (route !== 'none' && shown !== route) return new Error(t('Inzwischen würde die Analyse woanders rechnen. Bitte prüfen und noch einmal starten.'))
  if (route === 'own') return 'own'
  if (route === 'pc' && !pcOff) return 'pc'
  if (pcOld && !pcOff) return new Error(t(PC_OLD))
  return new Error(t('PC nicht erreichbar'))
}

/** The route after a fresh check: a run in flight keeps the one it was started on (its progress and cancel follow it). */
export const keptRoute = (shown: Route, fresh: Route, inFlight: 'pc' | 'own' | null): Route => (inFlight ? shown : fresh)

/** Whether "Abbrechen" must tell the PC: the way of the run in flight, not the route shown now (a PC run keeps billing). */
export const cancelsPc = (inFlight: 'pc' | 'own' | null, route: Route): boolean => (inFlight ? inFlight === 'pc' : route !== 'own')
