// With phone access on, KandleOS keeps running in the notification area: closing the window only hides it, so
// the store, sync, alarms and running analyses go on in the (hidden) window. With phone access off, nothing changes.
import { app, BrowserWindow, dialog, Menu, Notification, Tray } from 'electron'
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import icon from '../../resources/icon.png?asset'
import { t } from '../shared/i18n'
import { agentsRunning } from './agents'
import { analysisRunning } from './analysis'
import { linkEnabled, linkStatus, setLinkAutostart, setLinkEnabled, takeFirstHideHint } from './link'

let tray: Tray | null = null
let quitting = false
// GNOME shows no tray icons without an extension; there the window is minimized instead of hidden.
const noTray = process.platform === 'linux' && /gnome/i.test(process.env.XDG_CURRENT_DESKTOP ?? '')

const win = (): BrowserWindow | undefined => BrowserWindow.getAllWindows()[0]

export function showWindow(): void {
  const w = win()
  if (!w) return
  w.webContents.setBackgroundThrottling(true)
  if (w.isMinimized()) w.restore()
  w.show()
  w.focus()
}

/**
 * `silent`: without the system's own sound (price alarms ring themselves, services/alarmWatch.ts). Windows only:
 * on Linux Electron 44 does not pass it on, there the desktop decides.
 */
export function notify(title: unknown, body: unknown, silent?: unknown): void {
  if (typeof title === 'string' && Notification.isSupported())
    new Notification({ title: title.slice(0, 120), body: typeof body === 'string' ? body.slice(0, 300) : '', icon, silent: silent === true }).show()
}

const running = (): boolean => agentsRunning() || analysisRunning()
let asking = false

/** Asks first while an analysis runs, since quitting stops it. */
async function quit(): Promise<void> {
  if (asking) return
  if (running()) {
    asking = true
    const { response } = await dialog.showMessageBox({
      type: 'question',
      buttons: [t('Beenden'), t('Abbrechen')],
      defaultId: 1,
      cancelId: 1,
      message: t('Es läuft eine Analyse. KandleOS beenden und die Analyse abbrechen?')
    }).finally(() => (asking = false))
    if (response !== 0) return
  }
  quitting = true
  app.quit()
}

/**
 * Ctrl+Q and "Quit" in Electron's own menu bar ask like the X. Not in 'before-quit': a logout or shutdown (SIGTERM)
 * comes through there too and must not wait for an answer.
 */
export function askOnQuit(): void {
  const item = Menu.getApplicationMenu()?.items.flatMap((i) => i.submenu?.items ?? []).find((i) => i.role === 'quit')
  if (item) item.click = () => void quit()
}

/** Tray icon while phone access is on (call after every switch, and when the window reports its language). */
export function syncTray(): void {
  if (linkEnabled() && !noTray) {
    if (!tray) {
      tray = new Tray(icon)
      tray.on('click', showWindow)
    }
    tray.setContextMenu(
      Menu.buildFromTemplate([
        { label: t('Öffnen'), click: showWindow },
        {
          label: t('Handy-Kopplung aus'),
          click: async () => {
            await setLinkEnabled(false).catch((e: Error) => notify('KandleOS', e.message))
            syncTray()
            showWindow()
          }
        },
        { type: 'separator' },
        { label: t('Beenden'), click: () => void quit() }
      ])
    )
  } else if (tray) {
    tray.destroy()
    tray = null
  }
  // Port taken etc.: the icon says so, since phone access is on but not working.
  const { error } = linkStatus()
  tray?.setToolTip(error ? `KandleOS – ${t('Handy-Kopplung funktioniert nicht')}: ${error}` : 'KandleOS')
}

/** Closing hides (or minimizes) the window while phone access is on; without it, it asks first while an analysis runs. */
export function keepRunning(w: BrowserWindow): void {
  w.on('close', (e) => {
    if (quitting) return
    if (!linkEnabled()) {
      if (!running()) return
      e.preventDefault()
      return void quit()
    }
    e.preventDefault()
    // Hidden, Chromium would pause timers and requestAnimationFrame: sync and alarms must keep going.
    w.webContents.setBackgroundThrottling(false)
    if (noTray) w.minimize()
    else w.hide()
    if (takeFirstHideHint()) notify(t('KandleOS läuft im Infobereich weiter'), t('Über das Symbol im Infobereich öffnen oder beenden.'))
  })
}

app.on('before-quit', () => (quitting = true))

const loginFile = (): string => join(homedir(), '.config', 'autostart', 'kandleos.desktop')

/** The Linux entry's line that starts this copy again. */
function loginExec(): string {
  // The AppImage runs from a temporary mount (APPDIR); its own path is in APPIMAGE. Started from the terminal of another
  // AppImage, both are that one's. From source Electron needs the app's folder.
  const { APPIMAGE, APPDIR } = process.env
  const own = APPIMAGE && APPDIR && process.execPath.startsWith(APPDIR + '/') ? APPIMAGE : process.execPath
  const start = app.isPackaged ? [own] : [process.execPath, app.getAppPath()]
  // Without a usable sandbox Electron does not start without this switch; the AppImage finds that out itself at every start.
  const bare = own !== APPIMAGE && app.commandLine.hasSwitch('no-sandbox')
  return `Exec=${start.map((p) => `"${p}"`).join(' ')} --hidden${bare ? ' --no-sandbox' : ''}`
}

/**
 * At every start on Linux: the entry follows the app (moved, or an AppImage whose name holds the version). A run from
 * source only touches its own entry. Windows needs none: the installed path stays.
 */
export async function renewAutostart(): Promise<void> {
  if (process.platform !== 'linux') return
  const text = await readFile(loginFile(), 'utf8').catch(() => null)
  if (text === null || !(app.isPackaged || text.includes(process.execPath))) return
  const now = text.replace(/^Exec=.*$/m, loginExec)
  if (now !== text) await writeFile(loginFile(), now)
}

/** "Start with Windows" (or at login on Linux), in the notification area. */
export async function setAutostart(on: unknown): Promise<void> {
  const open = on === true
  await setLinkAutostart(open)
  if (process.platform === 'linux') {
    if (!open) return rm(loginFile(), { force: true })
    await mkdir(dirname(loginFile()), { recursive: true })
    await writeFile(loginFile(), `[Desktop Entry]\nType=Application\nName=KandleOS\n${loginExec()}\nX-GNOME-Autostart-enabled=true\n`)
  } else app.setLoginItemSettings({ openAtLogin: open, args: [...(app.isPackaged ? [] : [`"${app.getAppPath()}"`]), '--hidden'] })
}

/** Started at login with --hidden: hide only when there is a tray icon to come back through, else minimize. */
export function hiddenStart(): 'hide' | 'minimize' | null {
  if (!process.argv.includes('--hidden') || !linkEnabled()) return null
  return noTray ? 'minimize' : 'hide'
}
