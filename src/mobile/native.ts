import { registerPlugin, WebPlugin } from '@capacitor/core'
import { Directory, Encoding, Filesystem } from '@capacitor/filesystem'
import { fetchHttp } from '../data/http'
import type { NativeTrigger } from '../shared/alarms'
import type { Knot } from '../shared/lineAlarm'
import type { AlarmSource } from './alarmPlan'

// Our own Android plugin (android/app/src/main/java/.../KandleNativePlugin.java).
export interface KandleNativePlugin {
  secureGet(o: { name: string }): Promise<{ value: string | null }>
  secureSet(o: { name: string; value: string }): Promise<void>
  /** saved false: the phone could not write it (storage full), the entry is back after a restart. */
  secureRemove(o: { name: string }): Promise<{ saved: boolean } | void>
  /** Android notification; the same id replaces an older one. */
  showNotification(o: { id: number; title: string; body: string }): Promise<void>
  cancelNotification(o: { id: number }): Promise<void>
  /** Asks for the notification permission once (Android 13+). */
  requestNotify(): Promise<{ granted: boolean }>
  /** Hands the armed alarms (with their source) to the background check; empty stops it. */
  setAlarms(o: { alarms: NativeAlarm[]; instant: boolean }): Promise<void>
  /** Triggers the background check found since the last call. */
  takeTriggered(): Promise<{ list: NativeTrigger[] }>
  /** Background check "analysis done?" for a run this phone started on the PC (AnalysisWorker.java). */
  watchAnalysis(o: { symbol: string; started: number; op?: 'agents.job' | 'analysis.job' }): Promise<void>
  unwatchAnalysis(): Promise<void>
  /** A message to the PC, within `maxBytes` and twice `timeoutMs`, no redirect; null: not a plain 200. Fails like CapacitorHttp. */
  pcPost(o: { url: string; body: string; timeoutMs: number; maxBytes: number }): Promise<{ data?: string | null }>
  /** Empties a text clipboard after a pasted pairing code or AI key (both are secrets). */
  clearClipboard(): Promise<void>
  /** What the screen shows in this rectangle (CSS px) as a PNG in the app's cache, for sharing (share.ts). */
  snapshot(o: { x: number; y: number; width: number; height: number; dpr: number }): Promise<{ uri: string }>
  /**
   * Android's "Save as": copies the file `cache` (a plain name in the app's cache) to the place the user picks, offered
   * as `name`. Never pass the text itself (backupFiles.ts).
   */
  saveFile(o: { cache: string; name: string; type?: 'text/plain' }): Promise<{ saved: boolean }>
  /** Keeps the screen on during a cloud call: with the screen off the app has no internet and the call would die. */
  keepScreenOn(o: { on: boolean }): Promise<void>
}
export type NativeAlarm = {
  id: string
  symbol: string
  title: string
  op: 'above' | 'below'
  price: number
  /** Start of the alarm's current round (arming again changes it; AlarmStore.record compares it). */
  createdAt: number
  checkedUntil: number
  /** Line alarms: where the line runs (shared/lineAlarm.ts) and the notification text with `{price}` to fill in. */
  knots?: Knot[]
  body?: string
  /**
   * Position box target/stop (shared/boxAlarm.ts): which side, the other side's id, the entry, whether the pair waits
   * for it, when it was touched, and the text for a hit without the entry.
   */
  part?: 'target' | 'stop'
  pair?: string
  entry?: number
  wait?: boolean
  near?: boolean
  entryAt?: number
  bodyNoEntry?: string
} & AlarmSource

/** Browser preview only (npm run dev:mobile): keys live in memory and are gone on reload — never in web storage. */
class KandleNativeWeb extends WebPlugin implements KandleNativePlugin {
  private keys = new Map<string, string>()
  async secureGet({ name }: { name: string }) {
    return { value: this.keys.get(name) ?? null }
  }
  async secureSet({ name, value }: { name: string; value: string }) {
    this.keys.set(name, value)
  }
  async secureRemove({ name }: { name: string }) {
    this.keys.delete(name)
  }
  async showNotification({ title, body }: { id: number; title: string; body: string }) {
    console.info('[notification]', title, body)
  }
  async cancelNotification() {}
  async requestNotify() {
    return { granted: true }
  }
  async setAlarms() {}
  async takeTriggered() {
    return { list: [] }
  }
  async watchAnalysis() {}
  async unwatchAnalysis() {}
  async pcPost({ url, body, timeoutMs, maxBytes }: { url: string; body: string; timeoutMs: number; maxBytes: number }) {
    const res = await fetchHttp(url, { method: 'POST', body, headers: { 'Content-Type': 'application/json' }, redirect: 'manual', timeoutMs, maxBytes })
    return { data: res.ok ? await res.text() : null }
  }
  async clearClipboard() {}
  async keepScreenOn() {}
  async saveFile({ cache, name, type }: { cache: string; name: string; type?: 'text/plain' }) {
    const { data } = await Filesystem.readFile({ path: cache, directory: Directory.Cache, encoding: Encoding.UTF8 })
    const a = document.createElement('a')
    a.href = URL.createObjectURL(new Blob([data], { type: type ?? 'application/json' }))
    a.download = name
    a.click()
    setTimeout(() => URL.revokeObjectURL(a.href), 10_000)
    return { saved: true }
  }
  async snapshot(): Promise<{ uri: string }> {
    throw new Error('no screen picture in the browser')
  }
}

export const KandleNative = registerPlugin<KandleNativePlugin>('KandleNative', { web: () => new KandleNativeWeb() })
