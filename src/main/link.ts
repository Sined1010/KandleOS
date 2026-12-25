// "Phone access" (Android Abschnitt 2): a small HTTP service on the home network, only while switched on.
// One endpoint, POST /k, encrypted envelopes only (shared/link.ts), private senders only; linkHandler.ts decides.
import { app } from 'electron'
import { createServer, type IncomingMessage, type Server } from 'node:http'
import { hostname, networkInterfaces } from 'node:os'
import { decodePairing, encodePairing, isPrivateAddress, LINK_PORT, toB64url } from '../shared/link'
import { handleRequest, isKnown, mergeDevices, type LinkDevice, type LinkState, type SourceKeys } from './linkHandler'
import { homeIfaces } from './firewall'
import { t } from '../shared/i18n'
import { createSlots, MAX_CONNECTIONS } from './slots'
import { read, save, Unreadable } from './keys'

interface LinkFile {
  pcId: string
  enabled: boolean
  vpnHost: string
  autostart: boolean
  devices: LinkDevice[]
  removed?: { id: string; key: string }[]
  hideHintShown?: boolean
}

export interface LinkStatus {
  enabled: boolean
  port: number
  error: string | null
  vpnHost: string
  autostart: boolean
  devices: { id: string; name: string; lastSeen: number }[]
  /** Until when the shown QR code is valid (ms), or null. */
  pairingUntil: number | null
  /** Address of the last device that tried to pair since the code was shown, but with a code that is not valid. */
  knock: string | null
  /** Addresses in the pairing code. */
  addrs: string[]
}

// A forecast with 30 backtests carries up to 64 series of 2048 values.
const MAX_BODY = 8 * 1024 * 1024
const PAIRING_MS = 5 * 60 * 1000
// Encrypted like the stock keys (keys.ts): the device keys are as sensitive.
const FILES = ['link-devices.bin', 'link-devices.json'] as const

let file: LinkFile | null = null
// While the stored file cannot be decrypted (keyring locked): a fresh state that is not kept, so a later read finds it.
let unread: LinkFile | null = null
let pairing: LinkState['pairing'] = null
let knock: string | null = null
let server: Server | null = null
let error: string | null = null
let queue: Promise<unknown> = Promise.resolve()
let keys: () => SourceKeys = () => ({ finnhub: '', alpaca: null, stockSource: null, yahooExtra: false })
let forward: (op: string, args: unknown, device: string) => Promise<unknown> = async () => {
  throw new Error('unknown-op')
}
let onError: (message: string) => void = () => {}

const fresh = (): LinkFile => ({ pcId: crypto.randomUUID(), enabled: false, vpnHost: '', autostart: false, devices: [] })

function load(): LinkFile {
  if (file) return file
  try {
    file = JSON.parse(read(...FILES) ?? 'null')
  } catch (e) {
    // Saving the fresh state (the user switches phone access on) keeps the unreadable file aside (keys.ts).
    if (e instanceof Unreadable) return (unread ??= fresh())
    file = null
  }
  file ??= fresh()
  unread = null
  return file
}

// Removed, but the file still has them: locked out until the next start, and in the list for another try.
let stuck: LinkDevice[] = []
const persist = async (): Promise<void> => {
  const before = stuck
  await save(...FILES, JSON.stringify(load()))
  stuck = stuck.filter((d) => !before.includes(d))
}

export function linkStatus(): LinkStatus {
  const f = load()
  return {
    enabled: f.enabled,
    port: LINK_PORT,
    error,
    vpnHost: f.vpnHost,
    autostart: f.autostart,
    devices: [...f.devices, ...stuck].map(({ id, name, lastSeen }) => ({ id, name, lastSeen })),
    pairingUntil: pairing && pairing.exp > Date.now() ? pairing.exp : null,
    knock,
    addrs: addresses()
  }
}

/** What the window and the tray hand in: where the stock keys come from, who answers sync, who hears of a failed start. */
export function configureLink(o: { keys: () => SourceKeys; forward: typeof forward; onError: typeof onError }): void {
  keys = o.keys
  forward = o.forward
  onError = o.onError
}

/** `release` lets the next request in: once this one's counter is saved, or when it ends. */
async function answer(raw: string, from: string, release: () => void): Promise<string | null> {
  const f = load()
  const before = f.devices
  const open = pairing
  const now: LinkState = { pcId: f.pcId, pcName: hostname(), devices: before, removed: f.removed ?? [], pairing: open }
  if (!isKnown(raw, now)) return null
  let env: unknown
  try {
    env = JSON.parse(raw)
  } catch {
    return null
  }
  // Every counted request changes lastSeen (an uncounted one changes nothing); the final save is skipped when nothing
  // changed after the one in `accepted`.
  let saved = before
  const save = async (devices: LinkDevice[]) => {
    if (devices === saved) return
    saved = devices
    f.devices = mergeDevices(f.devices, before, devices)
    await persist()
  }
  const accepted = async (s: LinkState) => {
    await save(s.devices)
    release()
  }
  const { state, reply, badCode } = await handleRequest(env, now, { now: Date.now(), app: app.getVersion(), keys, forward, accepted, stillPaired: isPaired })
  // `pairing` stays set after the code ran out, so a late scan counts too; with the wizard closed nothing is kept.
  if (badCode && open && pairing === open) knock = from.replace(/^::ffff:/, '')
  // The window may take seconds to answer a sync: meanwhile a phone may have been removed or a new QR shown.
  if (state.pairing !== open && pairing === open) pairing = state.pairing
  await save(state.devices)
  return reply ? JSON.stringify(reply) : null
}

// 8 MB in network pieces are some 6,000.
const MAX_PIECES = 20_000
/** Hands over the whole body; hangs up on one too big or in too many pieces, as each piece costs memory of its own. */
export function readBody(req: IncomingMessage, done: (body: Buffer) => void): void {
  const chunks: Buffer[] = []
  let size = 0
  req.on('data', (c: Buffer) => {
    size += c.length
    if (size > MAX_BODY || chunks.length >= MAX_PIECES) req.socket.destroy()
    else chunks.push(c)
  })
  req.on('end', () => done(Buffer.concat(chunks)))
}

/** Resolves once the port is open or failed, so the status returned afterwards shows the error. */
function start(): Promise<void> {
  if (server) return Promise.resolve()
  error = null
  const s = createServer((req, res) => {
    // Strangers from outside the home network or VPN get nothing, not even an error page.
    if (!isPrivateAddress(req.socket.remoteAddress ?? '') || req.method !== 'POST' || req.url !== '/k') {
      req.socket.destroy()
      return
    }
    readBody(req, (body) => {
      // One at a time until its counter is saved, so two requests cannot both pass the same counter (only the read-only
      // uncounted ops of linkHandler.ts may, on purpose); the op itself (a forecast taking seconds) then runs beside the
      // next requests.
      let release!: () => void
      const turn = new Promise<void>((ok) => (release = ok))
      const run = queue.then(() => answer(body.toString('utf8'), req.socket.remoteAddress ?? '', release))
      queue = Promise.race([turn, run.then(() => {}, () => {})])
      run
        .then((out) => {
          if (out === null) return req.socket.destroy()
          res.writeHead(200, { 'Content-Type': 'application/json' }).end(out)
        })
        .catch(() => req.socket.destroy())
    })
  })
  let v4 = false
  s.on('error', (err: NodeJS.ErrnoException) => {
    // A kernel started without IPv6 (ipv6.disable=1) knows no '::'.
    if (err.code === 'EAFNOSUPPORT' && !v4) {
      v4 = true
      return void s.listen(LINK_PORT, '0.0.0.0')
    }
    error = err.code === 'EADDRINUSE' ? t('Port {port} ist belegt', { port: String(LINK_PORT) }) : err.message
    server = null
    // Started hidden at login, nobody would see it in the settings.
    onError(error)
  })
  // Strangers are dropped as they connect, so they cannot hold the few slots below until their headers time out.
  // A share per sender: one host cannot lock the phone out, and phones behind one VPN address still fit.
  const slots = createSlots(4)
  s.on('connection', (sock) => {
    const addr = sock.remoteAddress ?? ''
    if (!isPrivateAddress(addr) || !slots.take(addr)) return void sock.destroy()
    sock.once('close', () => slots.give(addr))
  })
  // Up to 8 MB per request may be buffered before it is decrypted: few connections, and none that dawdles.
  s.maxConnections = MAX_CONNECTIONS
  s.headersTimeout = 10_000
  s.requestTimeout = 30_000
  // '::' takes IPv4 too (dual stack); the sender check above filters both.
  s.listen(LINK_PORT, '::')
  server = s
  return new Promise((resolve) => {
    s.once('listening', resolve)
    s.on('error', () => server === null && resolve())
  })
}

function stop(): void {
  server?.close()
  // close() alone lets a phone's kept-alive connection go on for a few seconds.
  server?.closeAllConnections()
  server = null
  pairing = null
  knock = null
}

/** Called once at startup and whenever the switch changes. */
export async function setLinkEnabled(on: unknown): Promise<LinkStatus> {
  const f = load()
  const before = f.enabled
  f.enabled = on === true
  // Off is off at once, even when it cannot be saved.
  if (!f.enabled) stop()
  try {
    await persist()
  } catch (e) {
    if (!f.enabled) throw new Error(t('Die Handy-Kopplung ist aus, das ließ sich aber nicht speichern ({error}). Nach einem Neustart von KandleOS ist sie wieder an.', { error: (e as NodeJS.ErrnoException).code ?? (e as Error).message }))
    f.enabled = before
    throw e
  }
  if (f.enabled) await start()
  return linkStatus()
}

export const linkEnabled = (): boolean => load().enabled
export const resumeLink = (): void => void (load().enabled && start())

/** Private IPv4 addresses of this PC, plus the VPN address/hostname the user entered. */
function addresses(): string[] {
  const own = homeIfaces(networkInterfaces()).map((a) => a.address)
  const vpn = load().vpnHost
  // The VPN address may be one of this PC's own already.
  return [...new Set(vpn ? [...own, vpn] : own)]
}

export function startPairing(): string {
  if (!server) throw new Error(t('Handy-Kopplung ist aus'))
  const addrs = addresses()
  if (!addrs.length) throw new Error(t('Dieser PC hat gerade keine Adresse im Heimnetz. Ist er mit WLAN oder Kabel verbunden?'))
  const key = toB64url(crypto.getRandomValues(new Uint8Array(32)))
  const exp = Date.now() + PAIRING_MS
  pairing = { key, exp }
  knock = null
  return encodePairing({ v: 1, pc: load().pcId, name: hostname(), addrs, port: LINK_PORT, key, exp: Math.floor(exp / 1000) })
}

/** The wizard closed: its code stops working at once, not after 5 minutes. Only that code, never a newer one. */
export function cancelPairing(code: unknown): void {
  if (!isCurrentPairing(code)) return
  pairing = null
  knock = null
}

/** The code the wizard shows right now: the only one "Copy code" puts on the clipboard. */
export const isCurrentPairing = (code: unknown): code is string =>
  !!pairing && typeof code === 'string' && decodePairing(code)?.key === pairing.key

/** False from the moment a phone is removed, also for a request of it still running. */
export const isPaired = (id: string): boolean => load().devices.some((d) => d.id === id)

/**
 * Not while the list cannot be read (keyring locked): then every phone would look removed. For `by` also one not heard of
 * since `by` was paired: a phone unpaired only on its own side is still listed here beside its new pairing.
 */
export const isGone = (id: string, by?: string): boolean => {
  const at = (x?: string) => load().devices.find((d) => d.id === x)
  return !unread && (!isPaired(id) || at(id)!.lastSeen < (at(by)?.since ?? 0))
}

const KEEP_REMOVED = 20
export async function removeDevice(id: unknown): Promise<LinkStatus> {
  const f = load()
  const gone = f.devices.find((d) => d.id === id)
  f.devices = f.devices.filter((d) => d.id !== id)
  if (gone) f.removed = [{ id: gone.id, key: gone.key }, ...(f.removed ?? [])].slice(0, KEEP_REMOVED)
  try {
    await persist()
  } catch (e) {
    console.error('Kopplung löschen:', e)
    if (gone) stuck = [...stuck, gone]
    throw new Error(t('Das Handy ist nur bis zum nächsten Start von KandleOS gesperrt und danach wieder gekoppelt: Die Änderung ließ sich nicht speichern. Bitte entferne es noch einmal.'))
  }
  return linkStatus()
}

const HOST_RE = /^[A-Za-z0-9.:-]{0,253}$/
export async function setVpnHost(host: unknown): Promise<LinkStatus> {
  if (typeof host !== 'string' || !HOST_RE.test(host.trim())) throw new Error(t('Ungültige Adresse'))
  load().vpnHost = host.trim()
  await persist()
  return linkStatus()
}

export async function setLinkAutostart(on: boolean): Promise<void> {
  load().autostart = on
  await persist()
}

/** True once: the first time the window hides into the notification area, the user gets a hint. */
export function takeFirstHideHint(): boolean {
  const f = load()
  if (f.hideHintShown) return false
  f.hideHintShown = true
  void persist()
  return true
}

app.on('before-quit', stop)
