// Phone ↔ PC link on the phone: pairing in the Keystore-backed storage, a hello every 30 s while the app is in
// front, and the stock keys the PC hands over (the PC is their source while paired). Protocol in linkClient.ts.
import { App as CapApp } from '@capacitor/app'
import { switchPc, usePcStatus } from '../renderer/src/lib/pcStatus'
import { saveAlpacaKeys } from '../data/alpaca'
import type { PairingCode, SourceKeys } from '../shared/link'
import { staleSide } from '../shared/sync'
import type { StockSource } from '../shared/types'
import { resetSync, startStamping, syncWithPc } from '../renderer/src/services/sync'
import { useStore } from '../renderer/src/store/useStore'
import { notifyAlarm } from './alarmWatch'
import { appOwnStore } from './api'
import { pcHttp } from './capHttp'
import { createLinkClient, watchReach, type Pairing } from './linkClient'
import { KandleNative } from './native'

type Stored = Pairing & { keysVersion?: string }
const SECURE = 'link'
// shortcut: every sync sends the whole state both ways and writes both store files (13 KB at a small one, 30 KB each way with 150 symbols); let the PC say "nothing new" in its hello once that is megabytes.
const HELLO_MS = 30_000
/** A PC app before 1.2 builds all its indicators anew at every sync, also when nothing changed. */
const OLD_PC_MS = 3 * 60_000
let pcOld = false

async function load(): Promise<Stored | null> {
  try {
    return JSON.parse((await KandleNative.secureGet({ name: SECURE })).value ?? 'null')
  } catch {
    return null
  }
}
/** This phone's id at the paired PC. */
export const deviceId = async (): Promise<string | undefined> => (await load())?.deviceId
const save = (p: Stored) => KandleNative.secureSet({ name: SECURE, value: JSON.stringify(p) })

export { usePcStatus }

const client = createLinkClient({ http: pcHttp, load, save, onRemoved: async () => void (await unpair()) })
export const call = watchReach(client.call, (there) => {
  if (usePcStatus.getState().state !== (there ? 'offline' : 'online')) return
  usePcStatus.setState(there ? { state: 'online', lastSeen: Date.now() } : { state: 'offline' })
  // One lost answer must not grey the PC out until the next regular hello.
  if (!there) setTimeout(() => void hello(), 10_000)
}, () => usePcStatus.getState().pcId)

const NO_KEYS: SourceKeys = { finnhub: '', alpaca: null, stockSource: null, yahooExtra: false }

async function applyKeys(k: SourceKeys): Promise<void> {
  const s = useStore.getState()
  s.setFinnhubKey(k.finnhub)
  await saveAlpacaKeys(k.alpaca)
  const source = (['alpaca', 'yahoo', 'none'] as StockSource[]).find((v) => v === k.stockSource)
  // No source (unpaired, or none chosen on the PC yet): the start window asks again.
  if (source) s.setStockSource(source, k.yahooExtra === true)
  else useStore.setState({ stockSource: null, yahooExtra: false })
}

/** "Pixel 8" from the WebView's user agent, so the PC's device list shows something recognizable. */
const deviceName = () => /Android [\d.]+; ([^;)]+)/.exec(navigator.userAgent)?.[1]?.replace(/\s*Build\/.*$/, '').trim() || 'Android'

interface Hello {
  /** Missing while the PC's window is still loading: it does not know its stock source yet. */
  keysVersion?: string
  pcNow: number
  app?: string
}

/** Copies the phone's own analyses to the PC, beside everything else. A PC app before 1.2 names no version: it takes none. */
async function sendOwn(pcId: string, { app, pcNow }: Hello): Promise<void> {
  // It is noted beside every id sent.
  if (typeof app !== 'string' || !app || app.length > 40) return
  // Loaded only here: it pulls in the analysis code, which the start does without.
  const { transfer } = await import('./transfer')
  await transfer((op, args, ms) => call(op, args, ms, pcId), await appOwnStore(), { pcId, app }, pcNow)
}

/** Asks the PC whether it is there; fetches the stock keys again when they changed on the PC. */
export async function hello(): Promise<void> {
  // Raised by unpair() and a new pairing: a hello still under way sees it without a storage read (one that fails reads as
  // "no pairing" and must not clear the keys of a paired phone).
  const gen = client.gen()
  const p = await load()
  if (gen !== client.gen()) return
  if (!p) return usePcStatus.setState({ state: 'none' })
  usePcStatus.setState({ pcId: p.pcId })
  // Paired from the start: until the PC answers (seconds per address when it is off) it counts as off, not as unpaired.
  if (usePcStatus.getState().state === 'none') usePcStatus.setState({ state: 'offline', pcName: p.pcName })
  let reached: Hello | null = null
  try {
    const res = (await call('hello')) as Hello
    pcOld = typeof res.app !== 'string'
    if (res.keysVersion !== undefined && res.keysVersion !== p.keysVersion) {
      const keys = (await call('keys')) as SourceKeys
      // Unpaired or paired anew while the keys were on their way: they belong to a pairing that is gone.
      if (gen !== client.gen()) return
      await applyKeys(keys)
      // Unpaired during applyKeys: what it set after unpair() goes again.
      if (gen !== client.gen()) return void (await applyKeys(NO_KEYS).catch(() => {}))
      // Read again for the newest counter; checked after the read, so no unpair began before this save is issued.
      const now = await load()
      if (gen !== client.gen()) return
      if (now?.deviceId === p.deviceId) await save({ ...now, keysVersion: res.keysVersion })
    }
    // Unpaired while the answer was on its way: that PC is not "reachable" any more.
    if (gen !== client.gen()) return
    reached = res
    usePcStatus.setState({ state: 'online', pcName: p.pcName, lastSeen: Date.now() })
    // An alarm the PC reached first rings here too: the user may be away from the PC.
    // A box reached elsewhere keeps its hint when the entry was never seen.
    for (const a of await syncWithPc(p.pcId, call, () => gen === client.gen())) void notifyAlarm(a, a.box && a.box.entryAt === undefined ? 'no-entry' : undefined)
    usePcStatus.setState({ syncFailed: false })
  } catch (e) {
    // Unpaired or paired anew meanwhile: this answer is about a pairing that is gone.
    if (gen !== client.gen()) return
    const msg = (e as Error).message
    if (/removed|not-paired/.test(msg)) usePcStatus.setState({ state: 'none' })
    // Answered hello, then the sync failed (window busy, bad reply): the PC is there, the sync is what went wrong.
    // A format refusal says which app is older (staleSide), so the user knows which one to update.
    else if (reached && msg !== 'offline') usePcStatus.setState({ syncFailed: staleSide(msg) ?? true })
    else usePcStatus.setState({ state: 'offline', pcName: p.pcName })
  }
  // Behind the sync, and also when that failed; nobody waits for it, and what does not go over is tried again.
  if (reached && gen === client.gen() && usePcStatus.getState().state === 'online') void sendOwn(p.pcId, reached).catch(() => {})
}

/** Scanned or pasted code (linkClient.ts scan); false when the user did not want this PC. */
export async function pairWith(code: PairingCode, asks: Parameters<typeof client.scan>[2]): Promise<boolean> {
  const done = await client.scan(code, deviceName(), asks)
  if (done === 'cancelled') return false
  if (done !== 'learned') {
    await switchPc(code.pc, appOwnStore)
    await applyKeys(done.keys)
  }
  await hello()
  return true
}

/** Ends the pairing on this phone (also when the PC removed it): the stock keys came from the PC, so they go too; the start window asks again. False when the phone could not write it: after a restart it is paired again. */
export async function unpair(): Promise<boolean> {
  client.changed()
  const done = await KandleNative.secureRemove({ name: SECURE })
  await switchPc(null, appOwnStore)
  await applyKeys(NO_KEYS)
  resetSync()
  usePcStatus.setState({ state: 'none', pcName: '', lastSeen: null, syncFailed: false })
  return !done || done.saved
}

/** Hello (and sync) at start, every 30 s while in front, when the app or the network comes back, and 5 s after a change. */
export function startLink(): () => void {
  void hello()
  let soon = 0
  const stopStamping = startStamping(() => {
    clearTimeout(soon)
    soon = window.setTimeout(() => usePcStatus.getState().state !== 'none' && void hello(), 5000)
  })
  let asking = false
  const regular = () => {
    // One under way may wait behind a forecast for minutes: more of them would only queue up.
    if (asking || document.visibilityState !== 'visible') return
    if (pcOld && Math.abs(Date.now() - (usePcStatus.getState().lastSeen ?? 0)) < OLD_PC_MS) return
    asking = true
    void hello().finally(() => (asking = false))
  }
  const id = setInterval(regular, HELLO_MS)
  window.addEventListener('online', regular)
  const resume = CapApp.addListener('resume', () => void hello())
  return () => {
    stopStamping()
    clearTimeout(soon)
    clearInterval(id)
    window.removeEventListener('online', regular)
    void resume.then((h) => h.remove())
  }
}
