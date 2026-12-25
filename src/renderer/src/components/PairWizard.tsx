import qrcode from 'qrcode-generator'
import { X } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type { LinuxFirewall } from '../../../main/firewall'
import type { LinkStatus } from '../../../main/link'
import { t } from '../../../shared/i18n'
import { backAgain, gotThrough } from '../../../shared/link'
import { ipcError } from '../lib/format'

/** QR as SVG: generated from our own pairing code, never from outside input. Low error correction keeps it less dense
 * (easier for a phone camera to read off a screen, where nothing smudges it). */
function qrSvg(text: string): string {
  const qr = qrcode(0, 'L')
  qr.addData(text)
  qr.make()
  return qr.createSvgTag({ cellSize: 4, margin: 2, scalable: true })
}

const HELP_AFTER_MS = 30_000
const primary = 'rounded-lg bg-brand px-3 py-1.5 text-sm font-medium text-white shadow-glow hover:brightness-110'
const secondary = 'rounded-lg px-3 py-1.5 text-sm text-muted ring-1 ring-line hover:bg-line hover:text-white'

type Step =
  | { kind: 'start' }
  | { kind: 'firewall'; failed: boolean }
  | { kind: 'qr'; code: string; known: LinkStatus['devices']; since: number }
  | { kind: 'done'; name: string }
  | { kind: 'error'; message: string }

/**
 * "Pair a phone" step by step: switch the link on, on Windows let KandleOS through the firewall (one admin prompt),
 * show the QR code, and say when the phone has paired. Help appears only when nothing happens for a while.
 */
export default function PairWizard({ onClose, onStatus }: { onClose: () => void; onStatus: (s: LinkStatus) => void }) {
  const [step, setStep] = useState<Step>({ kind: 'start' })
  const [now, setNow] = useState(Date.now())
  const [link, setLink] = useState<LinkStatus | null>(null)
  const [others, setOthers] = useState<string[] | null>(null)
  const [linux, setLinux] = useState<LinuxFirewall | null>(null)
  const [commandCopied, setCommandCopied] = useState(false)
  // The code last copied: a new code shows "Copy code" again.
  const [copied, setCopied] = useState<string | null>(null)
  const firstButton = useRef<HTMLButtonElement>(null)
  const shown = useRef<string | null>(null)

  const fail = (e: unknown) => setStep({ kind: 'error', message: ipcError(e) })

  const showCode = async () => {
    const code = await window.api.link.startPairing()
    shown.current = code
    const s = await window.api.link.status()
    onStatus(s)
    setLink(s)
    setStep({ kind: 'qr', code, known: s.devices, since: Date.now() })
  }

  // Step 1, by itself: switch on; on Windows without our rule, ask first, since the admin prompt is coming.
  useEffect(() => {
    void (async () => {
      const s = await window.api.link.setEnabled(true)
      onStatus(s)
      if (s.error) return setStep({ kind: 'error', message: s.error })
      if ((await window.api.link.firewall()) === false) setStep({ kind: 'firewall', failed: false })
      else await showCode()
    })().catch(fail)
    // Once, when the wizard opens.
  }, [])

  // However the wizard closes (×, Esc, a button), the code it showed stops working; a phone already paired keeps its key.
  useEffect(() => () => void (shown.current && window.api.link.cancelPairing(shown.current)), [])

  // While the code is shown: count down and notice the new phone.
  useEffect(() => {
    if (step.kind !== 'qr') return
    const id = setInterval(() => {
      setNow(Date.now())
      void window.api.link.status().then((s) => {
        onStatus(s)
        setLink(s)
        const added = s.devices.find((d) => !step.known.some((k) => k.id === d.id))
        if (added) setStep({ kind: 'done', name: added.name })
      })
    }, 1000)
    return () => clearInterval(id)
  }, [step, onStatus])

  // Help only when the phone has not shown up for a while; then name the security suite that may be in the way.
  const helpDue = step.kind === 'qr' && now - step.since > HELP_AFTER_MS
  useEffect(() => {
    if (!helpDue || others !== null) return
    void window.api.link.otherFirewalls().then(setOthers, () => setOthers([]))
    void window.api.link.linuxFirewall().then(setLinux, () => {})
  }, [helpDue, others])

  // Esc closes the wizard only, not the settings underneath.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      e.stopPropagation()
      onClose()
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [onClose])
  useEffect(() => firstButton.current?.focus(), [step.kind])

  const left = link?.pairingUntil ? Math.max(0, Math.round((link.pairingUntil - now) / 1000)) : 0
  const knock = link?.knock
  const contact = step.kind === 'qr' && !!link && gotThrough(link.devices, step.since)
  const back = step.kind === 'qr' && link ? backAgain(step.known, link.devices, step.since) : null

  // Into <body>: the settings dialog has backdrop-blur, which would pin "fixed" to its scrolled content, out of view.
  return createPortal(
    <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/60" onClick={(e) => e.stopPropagation()}>
      <div role="dialog" aria-modal="true" aria-labelledby="pair-title" className="w-[420px] rounded-xl border border-line bg-panel p-5 text-sm shadow-2xl">
        <div className="mb-4 flex items-center justify-between">
          <h2 id="pair-title" className="text-base font-semibold text-white">
            {t('Handy koppeln')}
          </h2>
          <button type="button" onClick={onClose} className="text-muted hover:text-white" aria-label={t('Schließen')}>
            <X size={18} />
          </button>
        </div>

        {step.kind === 'start' && <p className="text-muted">{t('Einen Moment …')}</p>}

        {step.kind === 'firewall' && (
          <>
            <p className="mb-4 leading-relaxed text-slate-200">
              {step.failed
                ? t('Das hat nicht geklappt. Ohne diese Erlaubnis erreicht das Handy den PC meist nicht.')
                : t('Windows fragt gleich, ob KandleOS Verbindungen aus deinem Heimnetz annehmen darf. Bitte mit „Ja“ bestätigen.')}
            </p>
            <div className="flex justify-end gap-2">
              {step.failed && (
                <button type="button" className={secondary} onClick={() => void showCode().catch(fail)}>
                  {t('Trotzdem weiter')}
                </button>
              )}
              <button
                ref={firstButton}
                type="button"
                className={primary}
                onClick={() =>
                  void window.api.link
                    .addFirewall()
                    .then((ok) => (ok ? showCode() : setStep({ kind: 'firewall', failed: true })))
                    .catch(fail)
                }
              >
                {step.failed ? t('Nochmal versuchen') : t('Weiter')}
              </button>
            </div>
          </>
        )}

        {step.kind === 'qr' && (
          <>
            <div className="mx-auto mb-3 w-64 rounded-lg bg-white p-2" dangerouslySetInnerHTML={{ __html: qrSvg(step.code) }} />
            <p className="mb-1 text-center leading-relaxed text-slate-200">
              {t('Scanne den Code in der KandleOS-App am Handy: Menü ⋮ → Mit PC koppeln.')}
            </p>
            <p className="mb-1 text-center text-xs leading-relaxed text-muted">
              {t('Danach kopiert das Handy seine KI-Analysen und Buch-Einträge auf diesen PC. Am Handy bleibt alles erhalten.')}
            </p>
            {back && (
              <p className="mt-2 text-center text-slate-200" role="status">
                <span className="text-up">✓</span> {t('„{name}“ ist wieder verbunden.', { name: back })}
              </p>
            )}
            {knock && (
              <p className="mt-2 text-center leading-relaxed text-down" role="alert">
                {t('{ip} hat sich gemeldet, aber der Code passte nicht. Zeig einen neuen Code an und scanne ihn noch einmal.', { ip: knock })}
              </p>
            )}
            {left > 0 && (
              <>
                <p className="text-center text-xs text-muted">{t('Gültig noch {s} s.', { s: String(left) })}</p>
                <p className="mt-2 text-center text-xs text-muted">
                  {t('Kamera geht nicht?')}{' '}
                  <button
                    type="button"
                    className="text-accent underline-offset-2 hover:underline"
                    // A clipboard that refuses keeps the QR step: the code still works for the camera, no "copied" shows.
                    onClick={() => void window.api.link.copyPairing(step.code).then(() => setCopied(step.code), () => {})}
                  >
                    {copied === step.code ? t('Code kopiert ✓') : t('Code kopieren')}
                  </button>{' '}
                  {t('und in der App einfügen.')}
                </p>
              </>
            )}
            {/* A knock with a wrong code may come from any device on the network: this code stays valid beside the offer. */}
            {(left <= 0 || knock) && (
              <div className="mt-2 text-center">
                <button ref={firstButton} type="button" className={secondary} onClick={() => void showCode().catch(fail)}>
                  {t('Neuen Code anzeigen')}
                </button>
              </div>
            )}
            {/* A phone whose code did not match got through: neither the Wi-Fi nor a firewall is the problem. */}
            {helpDue && !knock && !back && (
              <div className="mt-4 rounded-lg bg-bg p-3 text-xs leading-relaxed text-muted">
                <p className="mb-1 font-semibold text-slate-200">{t('Klappt nicht?')}</p>
                {!contact && <p className="mb-1">{t('Bisher hat sich kein Gerät bei diesem PC ({addrs}) gemeldet.', { addrs: link?.addrs.join(', ') ?? '' })}</p>}
                <ul className="list-disc space-y-1 pl-4">
                  <li>{t('Ist das Handy im selben WLAN wie dieser PC?')}</li>
                  <li>{t('Ist die KandleOS-App auf dem Handy auf dem neuesten Stand?')}</li>
                  {!contact && others?.map((name) => (
                    <li key={name}>{t('Auf diesem PC läuft {name}. Erlaube dort KandleOS eingehende Verbindungen im Heimnetz.', { name })}</li>
                  ))}
                  {!contact && linux && !linux.command && <li>{t('Läuft hier eine Firewall, muss TCP {port} frei sein.', { port: String(link?.port) })}</li>}
                  {!contact && linux?.command && (
                    <li>
                      {t('Auf diesem PC ist die Firewall {name} an. Zum Freigeben im Terminal eingeben:', { name: linux.name! })}
                      <code className="my-1 block break-words rounded bg-panel p-2 text-slate-200">{linux.command}</code>
                      <button
                        type="button"
                        className="text-accent underline-offset-2 hover:underline"
                        onClick={() => void window.api.link.copyFirewall().then(() => setCommandCopied(true), () => {})}
                      >
                        {commandCopied ? t('Befehl kopiert ✓') : t('Befehl kopieren')}
                      </button>
                    </li>
                  )}
                </ul>
              </div>
            )}
          </>
        )}

        {step.kind === 'done' && (
          <>
            <p className="mb-4 leading-relaxed text-slate-200">
              <span className="text-up">✓</span>{' '}
              {t('„{name}“ ist gekoppelt. Watchlist, Zeichnungen und Alarme gleichen sich ab jetzt von selbst ab.', { name: step.name })}
            </p>
            <div className="flex justify-end">
              <button ref={firstButton} type="button" className={primary} onClick={onClose}>
                {t('Fertig')}
              </button>
            </div>
          </>
        )}

        {step.kind === 'error' && (
          <>
            <p className="mb-4 leading-relaxed text-down">{step.message}</p>
            <div className="flex justify-end">
              <button ref={firstButton} type="button" className={secondary} onClick={onClose}>
                {t('Schließen')}
              </button>
            </div>
          </>
        )}
      </div>
    </div>,
    document.body
  )
}
