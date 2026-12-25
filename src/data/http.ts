// The one door stock requests go through, so the same code runs in Electron's main process (plain fetch)
// and on Android (native HTTP, src/mobile/capHttp.ts), where a WebView fetch could not send a User-Agent
// or Cookie header and would be stopped by CORS.

import { t } from '../shared/i18n.ts'

export interface HttpInit {
  headers?: Record<string, string>
  /** 'manual': report a redirect (status 3xx) instead of following it. */
  redirect?: 'manual'
  timeoutMs: number
  /** Most bytes of an answer that are read (64 MB by default); more ends in an error. On the phone only the PC link keeps it (mobile/capHttp.ts). */
  maxBytes?: number
  /** GET by default; the phone link POSTs JSON. */
  method?: 'GET' | 'POST'
  body?: string
}
export interface HttpRes {
  status: number
  ok: boolean
  json(): Promise<any>
  text(): Promise<string>
  /** Cookies the server set, as "name=value" without attributes. */
  setCookies: string[]
}
export type Http = (url: string, init: HttpInit) => Promise<HttpRes>

const NO_NET = /unable to resolve host|no address associated|failed to connect|network is unreachable/i
/** How Android and Chromium (main/analysis.ts) name what else fails before a request is sent: no address, no connection, no trusted server. Not ERR_TIMED_OUT or ERR_SSL_PROTOCOL_ERROR: those come later too. */
const BEFORE_SENDING = /^(UnknownHostException|SSLHandshakeException)|ERR_(CONNECTION_REFUSED|CONNECTION_TIMED_OUT|INTERNET_DISCONNECTED|ADDRESS_UNREACHABLE|NAME_NOT_RESOLVED|PROXY_CONNECTION_FAILED|CERT_\w+)/
/** Whether a request without an answer surely never went out, by the transport's own words in `cause`; any other may have reached the server and been billed. */
export const neverSent = (e: unknown): boolean => {
  const cause = String((e as Error | null)?.cause ?? '')
  return NO_NET.test(cause) || BEFORE_SENDING.test(cause)
}
const CUT = /connection abort|connection reset|unexpected end of stream/i

/**
 * A request that got no answer, named as fetch names it (TypeError, a timeout TimeoutError): stocks.ts counts those as
 * the source failing. Android's own wording ("Unable to resolve host …") means nothing to the user; `code` is the Java
 * exception's class, which Capacitor sends along. The message is never empty, or stocks.ts would drop the error. Both
 * as they came stay in `cause`, for the pairing page.
 */
export function netError(msg: string, code?: string): Error {
  const timeout = code === 'SocketTimeoutException' || /timeout|timed out/i.test(msg)
  const offline = code === 'UnknownHostException' || (!timeout && NO_NET.test(msg))
  const err = new Error(offline ? t('Keine Internetverbindung') : timeout || !msg || CUT.test(msg) ? t('Keine Antwort vom Server') : msg, { cause: [code, msg].filter(Boolean).join(': ') })
  // Android reads a 4xx without a body as FileNotFoundException: the server did answer, so no source failure.
  if (code !== 'FileNotFoundException') err.name = timeout ? 'TimeoutError' : 'TypeError'
  return err
}

/** The largest answer asked for is a company's SEC figures (9 MB). */
const MAX_BYTES = 64 * 1024 * 1024
export const tooBig = (): Error => new Error(t('Die Antwort des Servers ist zu groß und wurde abgebrochen.'))
/** The whole body as text, read piece by piece: past `max` bytes the connection is closed. */
export async function bodyText(res: Response, max = MAX_BYTES): Promise<string> {
  const decoder = new TextDecoder()
  let text = ''
  let size = 0
  const reader = res.body?.getReader()
  for (let r = await reader?.read(); r && !r.done; r = await reader!.read()) {
    size += r.value.length
    if (size > max) {
      void reader!.cancel().catch(() => {})
      throw tooBig()
    }
    text += decoder.decode(r.value, { stream: true })
  }
  return text + decoder.decode()
}

export const fetchHttp: Http = async (url, init) => {
  const res = await fetch(url, {
    method: init.method ?? 'GET',
    body: init.body,
    headers: init.headers,
    redirect: init.redirect ?? 'follow',
    signal: AbortSignal.timeout(init.timeoutMs)
  })
  return {
    status: res.status,
    ok: res.ok,
    json: async () => JSON.parse(await bodyText(res, init.maxBytes)),
    text: () => bodyText(res, init.maxBytes),
    setCookies: res.headers.getSetCookie().map((c) => c.split(';')[0])
  }
}

const PAUSE_FIRST_MS = 30_000
const PAUSE_MAX_MS = 5 * 60_000
/** Per server and key: a pause after "too many requests" (429), doubling while it keeps refusing. */
const pauses = new Map<string, { until: number; ms: number }>()
const TOO_MANY: HttpRes = { status: 429, ok: false, json: async () => ({}), text: async () => '', setCookies: [] }

// Finnhub and Alpaca count their limits per key: a new key must be asked (finnhubCheck reads a 429 as "valid").
const pauseKey = (url: string, headers?: Record<string, string>): string =>
  new URL(url).host + '|' + (headers?.['X-Finnhub-Token'] ?? headers?.['APCA-API-KEY-ID'] ?? '')
// A pause further away than its own length: the clock was set back.
const pausing = (p: { until: number; ms: number } | undefined): boolean =>
  !!p && Date.now() < p.until && p.until - Date.now() <= p.ms

/** Milliseconds during which http() still answers this server (and key) with 429 itself; 0 when it would ask. */
export function pauseLeft(url: string, headers?: Record<string, string>): number {
  const p = pauses.get(pauseKey(url, headers))
  return pausing(p) ? p!.until - Date.now() : 0
}

let current: Http = fetchHttp
export function setHttp(h: Http): void {
  current = h
  pauses.clear()
}
/** The app's transport alone, for a `via` of http() that adds something to it. */
export const plainHttp: Http = (url, init) => current(url, init)
/**
 * Every source request (PC and phone). A server that answered 429 is not asked again during its pause, 30 s doubling
 * up to 5 min; the callers get the same 429 as from the server. Any other answer ends the pause. The cap is low:
 * chart loading and prices from that server (query1 for Yahoo; search is query2) wait the same pause.
 * `via`: another way to send it, with the same pause (the AI answers' longer wait, main/analysis.ts).
 * shortcut: the message stays "<host> HTTP 429" (also on the chart); a friendlier "Yahoo pausiert kurz" if users ask.
 */
export async function http(url: string, init: HttpInit, via: Http = current): Promise<HttpRes> {
  const key = pauseKey(url, init.headers)
  const paused = pauses.get(key)
  if (pausing(paused)) return TOO_MANY
  const res = await via(url, init)
  // Only the pause seen when asking: a slow answer to a request sent before a 429 must not lift the newer pause.
  if (res.status !== 429) {
    if (pauses.get(key) === paused) pauses.delete(key)
  } else {
    // A pause long over (more than its own length ago) starts again at the first step.
    const last = paused && Date.now() - paused.until <= paused.ms ? paused : undefined
    const ms = last ? Math.min(last.ms * 2, PAUSE_MAX_MS) : PAUSE_FIRST_MS
    pauses.set(key, { until: Date.now() + ms, ms })
  }
  return res
}

/**
 * For an analysis, which is paid for: asks up to twice more after a brief outage (5xx). Not for charts and quotes, they
 * ask again by themselves. Not after a timeout: the phone's search for similar companies has 60 s in all.
 */
export async function askAgain<T>(ask: () => Promise<T>, sleep: (ms: number) => Promise<void> = (ms) => new Promise((r) => setTimeout(r, ms))): Promise<T> {
  for (const ms of [1500, 3000]) {
    try {
      return await ask()
    } catch (e) {
      if (!/ HTTP 5\d\d$/.test((e as Error).message)) throw e
    }
    await sleep(ms)
  }
  return ask()
}
