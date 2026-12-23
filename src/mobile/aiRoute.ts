import { create } from 'zustand'
import { msg, t } from '../shared/i18n.ts'

// Kept tiny: the panel and the settings import this file, never ownRun.ts (that would pull the analysis into the PC window).

/** The providers the phone may ask itself: cloud only, never a local server. */
export type CloudProvider = 'anthropic' | 'openai' | 'google' | 'deepseek' | 'qwen'
export const CLOUD: CloudProvider[] = ['anthropic', 'openai', 'google', 'deepseek', 'qwen']

/** Where an AI analysis runs: on the paired PC or on this phone; 'none' until the way was asked for. */
export type Route = 'pc' | 'own' | 'none'

/** The way the panel shows, whether the paired PC's app is too old for this analysis or gave no proper answer, and the runs on this phone (runsHere); set only by analysis.available() (api.ts). */
export const useAiRoute = create<{ route: Route; pcOld: boolean; pcFailed: boolean; ownRuns: boolean; savedRuns: boolean }>(() => ({ route: 'none', pcOld: false, pcFailed: false, ownRuns: false, savedRuns: false }))
/** `ownRuns`: this phone ran one itself, so the note on provider and cost was seen; `savedRuns`: there is one to open, also from a backup. */
export const runsHere = (runs: { origin: 'own' | 'backup' }[]) => ({ ownRuns: runs.some((r) => r.origin === 'own'), savedRuns: runs.length > 0 })
/** Whether this phone runs it itself; the one place that says so for every component. The PC window has no route. */
export const useOwnWay = (): boolean => useAiRoute((s) => s.route === 'own')

/** Why a paired phone runs it itself; null without a PC, or while the PC was not asked yet. */
export function whyOwn(pc: 'none' | 'online' | 'offline', said: { pcOld: boolean; pcFailed: boolean }): 'off' | 'old' | 'failed' | null {
  if (pc === 'none') return null
  return pc === 'offline' ? 'off' : said.pcOld ? 'old' : said.pcFailed ? 'failed' : null
}

/** Stands at every start on this phone. */
export const KEEP_OPEN = msg('App während der Analyse offen lassen. Schließt du sie, kann das Ergebnis verloren sein, bezahlt ist es trotzdem.')
export const PC_OLD = msg('Dein PC kennt diese Analyse noch nicht. Bitte KandleOS am PC aktualisieren.')

/** The PC when it offers the analysis; else this phone. */
export async function chooseRoute(pcOnline: boolean, pcOffers: () => Promise<boolean>): Promise<'pc' | 'own'> {
  return pcOnline && (await pcOffers().then((r) => r === true, () => false)) ? 'pc' : 'own'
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
