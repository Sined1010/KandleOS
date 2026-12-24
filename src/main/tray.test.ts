// Closing the window while a paid analysis runs; electron, the runs and the phone link are stand-ins.
import { registerHooks } from 'node:module'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

const g = globalThis as unknown as { tray: { packaged: boolean; noSandbox: boolean; running: boolean; linked: boolean; asked: number; quits: number; quitItem: { role: string; click: () => void }; answer: (r: { response: number }) => void } }
g.tray = { packaged: true, noSandbox: false, running: false, linked: false, asked: 0, quits: 0, quitItem: { role: 'quit', click: () => void g.tray.quits++ }, answer: () => {} }
const STAND_INS: Record<string, string> = {
  electron: `const s = globalThis.tray
export const app = { on: () => {}, quit: () => void s.quits++, get isPackaged() { return s.packaged }, getAppPath: () => '/src/kandle os', commandLine: { hasSwitch: (n) => n === 'no-sandbox' && s.noSandbox } }
export const BrowserWindow = { getAllWindows: () => [] }
export const dialog = { showMessageBox: () => (s.asked++, new Promise((ok) => (s.answer = ok))) }
export const Menu = { getApplicationMenu: () => ({ items: [{}, { submenu: { items: [{ role: 'close' }, s.quitItem] } }] }) }, Tray = class {}, Notification = class { static isSupported() { return false } }`,
  './agents': 'export const agentsRunning = () => false',
  './analysis': 'export const analysisRunning = () => globalThis.tray.running',
  './link': `export const linkEnabled = () => globalThis.tray.linked, linkStatus = () => ({}), setLinkAutostart = () => {}, setLinkEnabled = () => {}, takeFirstHideHint = () => false`
}
registerHooks({
  resolve: (name, context, next) => {
    const code = STAND_INS[name] ?? (name.endsWith('.png?asset') ? 'export default ""' : undefined)
    return code !== undefined ? { url: `data:text/javascript,${encodeURIComponent(code)}`, shortCircuit: true } : next(/^\.\.?\//.test(name) && !/\.\w+$/.test(name) ? `${name}.ts` : name, context)
  }
})
const { askOnQuit, keepRunning, renewAutostart, setAutostart } = await import('./tray.ts')
const s = g.tray

/** One click on X; whether the window stayed. */
let close: (e: { preventDefault(): void }) => void
let hidden = 0
keepRunning({ on: (_: string, f: typeof close) => (close = f), webContents: { setBackgroundThrottling() {} }, hide: () => hidden++, minimize: () => hidden++ } as never)
const click = (): boolean => {
  let stayed = false
  close({ preventDefault: () => (stayed = true) })
  return stayed
}
const settled = () => new Promise((ok) => setTimeout(ok, 0))

test('without phone access, X asks before it ends a running analysis, and closes at once when none runs', async () => {
  assert.equal(click(), false)
  assert.equal(s.asked, 0)

  s.running = true
  assert.equal(click(), true)
  // A second click while the question is open brings no second one.
  assert.equal(click(), true)
  assert.equal(s.asked, 1)
  s.answer({ response: 1 })
  await settled()
  assert.equal(s.quits, 0)

  // With phone access the window only hides: the run goes on, nothing to ask.
  s.linked = true
  assert.equal(click(), true)
  assert.deepEqual([s.asked, hidden], [1, 1])
  s.linked = false

  assert.equal(click(), true)
  s.answer({ response: 0 })
  await settled()
  assert.deepEqual([s.asked, s.quits], [2, 1])
  assert.equal(click(), false)
})

test('Ctrl+Q and "Quit" in the menu ask before they end a running analysis, also with phone access, and quit at once when none runs', async () => {
  askOnQuit()
  Object.assign(s, { running: true, linked: true, asked: 0, quits: 0 })
  s.quitItem.click()
  s.quitItem.click()
  assert.deepEqual([s.asked, s.quits], [1, 0])
  s.answer({ response: 1 })
  await settled()
  assert.equal(s.quits, 0)

  Object.assign(s, { running: false, linked: false })
  s.quitItem.click()
  assert.deepEqual([s.asked, s.quits], [1, 1])
})

test('start at login starts this copy again: from source with its folder, without sandbox as now, and after a move', { skip: process.platform !== 'linux' }, async () => {
  const { HOME, APPIMAGE, APPDIR } = process.env
  const home = mkdtempSync(join(tmpdir(), 'kandleos-'))
  const file = join(home, '.config/autostart/kandleos.desktop')
  const exec = () => /^Exec=(.*)$/m.exec(readFileSync(file, 'utf8'))![1]
  const me = `"${process.execPath}"`
  try {
    Object.assign(process.env, { HOME: home, APPIMAGE: '/apps/KandleOS-1.AppImage', APPDIR: dirname(process.execPath) })
    // Off: a start of the app does not switch it on.
    await renewAutostart()
    assert.equal(existsSync(file), false)
    await setAutostart(true)
    assert.equal(exec(), '"/apps/KandleOS-1.AppImage" --hidden')
    // The next version has another file name; what the desktop wrote into the entry stays.
    writeFileSync(file, readFileSync(file, 'utf8').replace('enabled=true', 'enabled=false'))
    process.env.APPIMAGE = '/apps/KandleOS-2.AppImage'
    await renewAutostart()
    assert.equal(exec(), '"/apps/KandleOS-2.AppImage" --hidden')
    assert.match(readFileSync(file, 'utf8'), /enabled=false/)
    // The AppImage finds out itself at every start whether it needs the switch; written down it would stay for good.
    s.noSandbox = true
    await renewAutostart()
    assert.equal(exec(), '"/apps/KandleOS-2.AppImage" --hidden')
    s.noSandbox = false
    // Installed, but started from the terminal of an editor that is an AppImage itself.
    Object.assign(process.env, { APPIMAGE: '/apps/editor.AppImage', APPDIR: '/tmp/.mount_editor' })
    await setAutostart(true)
    assert.equal(exec(), `${me} --hidden`)
    // From source: the installed copy keeps its entry.
    writeFileSync(file, '[Desktop Entry]\nExec="/apps/KandleOS-2.AppImage" --hidden\n')
    s.packaged = false
    await renewAutostart()
    assert.equal(exec(), '"/apps/KandleOS-2.AppImage" --hidden')
    await setAutostart(true)
    assert.equal(exec(), `${me} "/src/kandle os" --hidden`)
    // An entry of before, which started Electron without the app, is put right.
    writeFileSync(file, `[Desktop Entry]\nExec=${me} --hidden\n`)
    s.noSandbox = true
    await renewAutostart()
    assert.equal(exec(), `${me} "/src/kandle os" --hidden --no-sandbox`)
  } finally {
    s.packaged = true
    s.noSandbox = false
    process.env.HOME = HOME
    if (APPIMAGE === undefined) delete process.env.APPIMAGE
    else process.env.APPIMAGE = APPIMAGE
    if (APPDIR === undefined) delete process.env.APPDIR
    else process.env.APPDIR = APPDIR
    rmSync(home, { recursive: true, force: true })
  }
})
