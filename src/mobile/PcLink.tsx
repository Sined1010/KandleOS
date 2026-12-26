import jsQR from 'jsqr'
import { Check } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { fixed } from '../renderer/src/lib/format'
import { providerById } from '../shared/agents'
import { msg, t } from '../shared/i18n'
import { decodePairing } from '../shared/link'
import { CLOUD, OWN_RUNS, useOwnRunning } from './aiRoute'
import { beforePairing } from './api'
import Layer from './Layer'
import { pairWith, unpair, usePcStatus } from './link'
import { KandleNative } from './native'
import { ask, tell } from './MessageBox'
import { Offline, type Miss } from './linkClient'
import PhoneAiSettings, { removeKey } from './PhoneAiSettings'
import { useStoredKeys } from './phoneKeys'
import { qrReader } from './qrReader'

const button = 'rounded-lg px-4 py-3 text-sm text-white ring-1 ring-line disabled:opacity-40'

const WHY: Record<Miss['why'], string> = {
  silent: msg('keine Antwort'),
  unreachable: msg('keine Verbindung'),
  code: msg('Code nicht angenommen')
}
/** How long the camera may find nothing before the page says so. */
const BLIND_MS = 10_000

// Loaded on use: it pulls in the whole run.
const ownRun = () => import('./ownRun')
/** Pairing changes the keys and the price source under an own run: none may start until the returned function is called; null while one runs. */
const holdRuns = async () => (await ownRun()).holdRuns(t('Das Handy wird gerade gekoppelt oder entkoppelt. Starte die Analyse danach.'))

/** Why pairing failed: per address what happened, with Android's own words below, so a screenshot is enough to help. */
function Failed({ misses }: { misses: Miss[] }) {
  const wrongCode = misses.some((m) => m.why === 'code')
  return (
    <>
      <p className="font-semibold text-down">{wrongCode ? t('PC gefunden, aber der Code gilt nicht mehr.') : t('Der PC antwortet nicht')}</p>
      <ul className="my-2 divide-y divide-line text-xs">
        {misses.map((m) => (
          <li key={m.addr} className="py-1.5">
            <div className="flex justify-between gap-2">
              <span className="break-all text-slate-200">{m.addr}</span>
              <span className="shrink-0 text-muted">{t(WHY[m.why])}</span>
            </div>
            {m.raw && <p className="break-all text-[11px] text-muted">{m.raw}</p>}
          </li>
        ))}
      </ul>
      {wrongCode ? (
        <p className="text-xs leading-relaxed">{t('Am PC einen neuen Code anzeigen und noch einmal scannen.')}</p>
      ) : (
        <ul className="list-disc space-y-1 pl-4 text-xs leading-relaxed">
          <li>{t('Sind Handy und PC im selben WLAN? Ein Gast-WLAN trennt Geräte voneinander.')}</li>
          <li>{t('Ein VPN am Handy oder PC kurz ausschalten.')}</li>
          <li>{t('Blockt eine Firewall am PC? Hilfe dazu steht dort unter dem Code.')}</li>
        </ul>
      )}
    </>
  )
}

// Android's WebView has a built-in barcode reader (from the phone's own system services, nothing we ship); it reads a
// code off a screen far better than jsQR. Without a working one (phones without Google services) jsQR does the work.
type Detector = { detect(src: CanvasImageSource): Promise<{ rawValue: string }[]> }
const Barcode = (window as unknown as { BarcodeDetector?: new (o: { formats: string[] }) => Detector }).BarcodeDetector
const SIDE = 800

/** The camera's centre square (what the preview shows), scaled down for jsQR, which is slow on full frames. */
function readWithJsQR(v: HTMLVideoElement, canvas: HTMLCanvasElement): string | null {
  const s = Math.min(v.videoWidth, v.videoHeight)
  canvas.width = canvas.height = SIDE
  const g = canvas.getContext('2d', { willReadFrequently: true })!
  // jsQR gives up on camera noise (made-up frames: 0 of 18 read as they are, all of them slightly blurred).
  g.filter = 'blur(1px)'
  g.drawImage(v, (v.videoWidth - s) / 2, (v.videoHeight - s) / 2, s, s, 0, 0, SIDE, SIDE)
  return jsQR(g.getImageData(0, 0, SIDE, SIDE).data, SIDE, SIDE)?.data ?? null
}

/** Camera + the WebView's barcode reader (or jsQR): reads the code the PC shows under Settings → Phone access. */
function PairPage({ onDone }: { onDone(): void }) {
  const video = useRef<HTMLVideoElement>(null)
  const [pasted, setPasted] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | Miss[] | null>(null)
  // The camera found nothing for a while: say so, or a page that never reacts is all the user sees.
  const [blind, setBlind] = useState(false)
  const paused = useRef(false)
  const closed = useRef(false)
  useEffect(() => {
    closed.current = false
    return () => void (closed.current = true)
  }, [])
  // The PC the settling and the warning below are done for: a second try does not repeat them.
  const agreed = useRef('')
  const [camera, setCamera] = useState(true)
  // Android's WebView shows a grey placeholder until the first frame; the view stays hidden (space kept) until then.
  const [live, setLive] = useState(false)

  const tryCode = async (text: string, pasted = false) => {
    const code = decodePairing(text.trim())
    // Whatever went wrong stays on the page: the camera, still on the code, rests until "scan again".
    paused.current = true
    if (!code) return setError(t('Das ist kein KandleOS-Kopplungscode.'))
    setBusy(true)
    setError(null)
    let release: (() => void) | null = null
    try {
      release = await holdRuns()
      if (!release) throw new Error(t(OWN_RUNS))
      // Another PC may use another price source: what is due is settled first, and what stays open is named.
      if (code.pc !== usePcStatus.getState().pcId && code.pc !== agreed.current) {
        const open = await beforePairing().catch(() => 0)
        // Closed meanwhile: not paired behind the user's back.
        if (closed.current) return
        const warning = open === 1
          ? t('1 offener Aktien-Eintrag im Entscheidungs-Buch lässt sich nie auswerten, falls dein PC eine andere Kursquelle nutzt.')
          : t('{n} offene Aktien-Einträge im Entscheidungs-Buch lassen sich nie auswerten, falls dein PC eine andere Kursquelle nutzt.', { n: fixed(open, 0) })
        if (open > 0 && !(await ask(warning, t('Trotzdem koppeln')))) return onDone()
        if (closed.current) return
        agreed.current = code.pc
      }
      await pairWith(code, {
        other: (pc, old) => ask(t('Dieser Code gehört zu einem anderen PC („{pc}“). Das Handy ist danach nicht mehr mit „{old}“ gekoppelt.', { pc, old }), t('Neu koppeln')),
        first: (pc, addrs) =>
          ask(t('Mit „{pc}“ koppeln ({addrs})? Dieser PC bekommt Watchlist, Zeichnungen, Alarme, KI-Analysen und Entscheidungs-Buch des Handys. Koppeln nur, wenn der Code von deinem eigenen PC stammt.', { pc, addrs: addrs.join(', ') }), t('Koppeln'))
      })
      // The pasted code holds the pairing secret: it should not stay on the clipboard.
      if (pasted) void KandleNative.clearClipboard().catch(() => {})
      onDone()
    } catch (e) {
      setError(e instanceof Offline ? e.misses : (e as Error).message)
      setBusy(false)
    } finally {
      release?.()
    }
  }
  const tryRef = useRef(tryCode)
  tryRef.current = tryCode

  useEffect(() => {
    let stream: MediaStream | null = null
    let closed = false
    let timer = 0
    let since = 0
    let reading = false
    const canvas = document.createElement('canvas')
    const detector = Barcode ? new Barcode({ formats: ['qr_code'] }) : null
    navigator.mediaDevices
      // High resolution: the code is dense and shown on a screen; at the default 640×480 its squares are too small.
      ?.getUserMedia({ video: { facingMode: 'environment', width: { ideal: 1920 }, height: { ideal: 1080 } } })
      .then((s) => {
        stream = s
        const v = video.current
        // The page closed while the camera was starting (permission prompt, slow start): switch it off again.
        if (closed || !v) return s.getTracks().forEach((tr) => tr.stop())
        v.srcObject = s
        void v.play()
        const read = qrReader(
          detector && (async () => (await detector.detect(v)).map((r) => r.rawValue)),
          () => readWithJsQR(v, canvas)
        )
        timer = window.setInterval(async () => {
          if (paused.current) {
            since = 0
            return setBlind(false)
          }
          // Counted without a picture and with a failing reader too: either way the user sees nothing happen.
          since ||= Date.now()
          setBlind(Date.now() - since > BLIND_MS)
          if (reading || !v.videoWidth) return
          reading = true
          try {
            const text = await read()
            if (text && !paused.current && !closed) void tryRef.current(text)
          } catch {
            // a frame that could not be read; the next one comes in 200 ms
          } finally {
            reading = false
          }
        }, 200)
      })
      .catch(() => setCamera(false))
    return () => {
      closed = true
      clearInterval(timer)
      stream?.getTracks().forEach((tr) => tr.stop())
    }
  }, [])

  return (
    <Layer id="pair" title={t('Mit PC koppeln')} onClose={onDone}>
      <p className="mb-3 text-muted">{t('Am PC: Einstellungen → Handy koppeln → Jetzt koppeln. Dann den Code hier scannen.')}</p>
      {camera ? (
        <>
          <div className={`relative mb-2 ${live ? '' : 'invisible'}`}>
            <video ref={video} playsInline muted onPlaying={() => setLive(true)} className="aspect-square w-full rounded-xl bg-black object-cover" />
            {/* Aim frame: the whole code with some margin inside it reads best. */}
            <div className="pointer-events-none absolute inset-[12%] rounded-lg border-2 border-white/70" />
          </div>
          <p className="mb-3 text-xs text-muted">{t('Den ganzen Code mit etwas Rand in den Rahmen halten, nicht zu nah.')}</p>
          {blind && <p className="mb-3 text-slate-200">{t('Kamera erkennt den Code nicht? Am PC „Code kopieren“ und hier einfügen.')}</p>}
        </>
      ) : (
        <p className="mb-3 text-muted">
          {t('Die App darf die Kamera nicht nutzen. In den Android-Einstellungen bei KandleOS die Kamera erlauben, oder den Code am PC kopieren und hier einfügen.')}
        </p>
      )}
      <textarea
        value={pasted}
        onChange={(e) => setPasted(e.target.value)}
        placeholder="kandleos:…"
        rows={3}
        spellCheck={false}
        className="mb-2 w-full rounded-lg bg-panel p-2 font-mono text-xs outline-none ring-1 ring-line focus:ring-accent"
      />
      <button type="button" disabled={busy || !pasted.trim()} onClick={() => tryCode(pasted, true)} className={button}>
        {busy ? t('Kopple …') : t('Code einfügen und koppeln')}
      </button>
      {error && (
        <div className="mt-3" role="alert">
          {typeof error === 'string' ? <p className="text-down">{error}</p> : <Failed misses={error} />}
          {camera && (
            <button
              type="button"
              className={`mt-3 ${button}`}
              onClick={() => {
                setError(null)
                paused.current = false
              }}
            >
              {t('Nochmal scannen')}
            </button>
          )}
        </div>
      )}
    </Layer>
  )
}

/** The phone's own AI keys, to enter and delete them: with the PC there, nothing else leads to their setup. */
function StoredKeys() {
  const stored = useStoredKeys(true)
  const running = useOwnRunning((s) => s.running)
  const [error, setError] = useState('')
  const [setup, setSetup] = useState(false)
  const there = CLOUD.filter((p) => stored?.[p])
  return (
    <div className="mt-5 border-t border-line pt-3">
      <h3 id="phone-keys" className="font-semibold text-slate-200">{t('KI-Keys auf diesem Handy')}</h3>
      <p className="my-2 text-xs leading-relaxed text-muted">{t('Damit rechnet das Handy KI-Analysen selbst, wenn kein PC erreichbar ist.')}</p>
      {there.length > 0 && <ul aria-labelledby="phone-keys">
        {there.map((p) => (
          <li key={p} className="flex items-center justify-between">
            <span id={`phone-key-${p}`} className="inline-flex items-center gap-1 text-slate-200">
              <Check size={15} className="text-up" aria-hidden /> {t(providerById(p).label)}
            </span>
            <button type="button" disabled={running} aria-describedby={`phone-key-${p}`} onClick={() => void removeKey(p).then(setError)} className="min-h-11 px-3 text-down-soft disabled:opacity-40">
              {t('Löschen')}
            </button>
          </li>
        ))}
      </ul>}
      {running && <p role="status" className="text-xs text-muted">{t(OWN_RUNS)}</p>}
      {error && <p role="alert" className="text-down-soft">{error}</p>}
      <button type="button" aria-describedby="phone-keys" onClick={() => setSetup(true)} className={button}>
        {t('Einrichten')}
      </button>
      {setup && <PhoneAiSettings onClose={() => setSetup(false)} />}
    </div>
  )
}

/** Menu → Mit PC koppeln (phone): pair, see whether the PC is there, unpair; enter or delete the phone's own AI keys. */
export default function PcLink() {
  const { state, pcName, lastSeen, syncFailed } = usePcStatus()
  const [pairing, setPairing] = useState(false)
  const [leaving, setLeaving] = useState(false)
  const pair = async () => ((await ownRun()).ownRunning() ? tell(t(OWN_RUNS)) : setPairing(true))
  const leave = async () => {
    const release = await holdRuns()
    if (!release) return void tell(t(OWN_RUNS))
    try {
      const yes = await ask(
        t('Vom PC entkoppeln? Die vom PC übernommenen Kurs-Keys werden auf dem Handy gelöscht. Am PC das Gerät unter „Handy koppeln“ ebenfalls entfernen.'),
        t('Entkoppeln'),
        { danger: true }
      )
      if (!yes) return
      setLeaving(true)
      // While the PC's keys are still here: what is due in the decision book is settled once more.
      await beforePairing().catch(() => 0)
      if (!(await unpair())) void tell(t('Das Handy ist entkoppelt, das ließ sich aber nicht dauerhaft speichern: Nach einem Neustart der App ist es wieder gekoppelt. Ist der Speicher voll? Entferne das Handy auch am PC.'))
    } finally {
      setLeaving(false)
      release()
    }
  }
  return (
    <section>
      {state === 'none' ? (
        <>
          <p className="mb-2 text-xs leading-relaxed text-muted">
            {t('Koppeln gleicht Watchlist, Zeichnungen, Chart-Stände und Alarme mit KandleOS am PC ab und übernimmt dessen Kurs-Keys. KI-Analysen und Entscheidungs-Buch tauschen beide aus.')}
          </p>
          <ol className="mb-3 list-decimal space-y-1 pl-5 text-xs leading-relaxed text-slate-300">
            <li>{t('KandleOS am PC öffnen; Handy und PC im selben WLAN.')}</li>
            <li>{t('Am PC: Einstellungen → Handy koppeln → Jetzt koppeln. Ein QR-Code erscheint.')}</li>
            <li>{t('Hier auf „Mit PC koppeln“ tippen und den Code scannen.')}</li>
          </ol>
          <button type="button" onClick={() => void pair()} className={button}>
            {t('Mit PC koppeln')}
          </button>
        </>
      ) : (
        <>
          <div className="flex items-center gap-2 text-xs">
          <span className={`h-2 w-2 rounded-full ${state === 'online' ? 'bg-up' : 'bg-muted'}`} />
          <span className="text-slate-200">{pcName}</span>
          <span className="text-muted">
            {state === 'online' ? (syncFailed === 'pc' ? t('erreichbar · kein Abgleich: KandleOS am PC aktualisieren') : syncFailed === 'phone' ? t('erreichbar · kein Abgleich: KandleOS-App am Handy aktualisieren') : syncFailed ? t('erreichbar · Abgleich fehlgeschlagen') : t('erreichbar')) : lastSeen ? t('PC aus · zuletzt {when}', { when: new Date(lastSeen).toLocaleString() }) : t('PC aus')}
          </span>
          <button
            type="button"
            disabled={leaving}
            className="ml-auto text-muted active:text-down"
            onClick={() => void leave()}
          >
            {leaving ? t('Einen Moment …') : t('Entkoppeln')}
          </button>
          </div>
          {state === 'offline' && (
            <>
              <p className="my-2 text-xs leading-relaxed text-muted">
                {t('PC ist an? Dann hat er vielleicht eine neue Adresse: am PC „Jetzt koppeln“ öffnen und den Code neu scannen. Zeichnungen und Alarme bleiben.')}
              </p>
              <button type="button" onClick={() => void pair()} className={button}>
                {t('Code neu scannen')}
              </button>
            </>
          )}
        </>
      )}
      <StoredKeys />
      {pairing && <PairPage onDone={() => setPairing(false)} />}
    </section>
  )
}
