// Closing the window while a paid analysis runs; electron, the runs and the phone link are stand-ins.
import { registerHooks } from 'node:module'
import { test } from 'node:test'
import assert from 'node:assert/strict'

const g = globalThis as unknown as { tray: { running: boolean; linked: boolean; asked: number; quits: number; answer: (r: { response: number }) => void } }
g.tray = { running: false, linked: false, asked: 0, quits: 0, answer: () => {} }
const STAND_INS: Record<string, string> = {
  electron: `const s = globalThis.tray
export const app = { on: () => {}, quit: () => void s.quits++ }
export const BrowserWindow = { getAllWindows: () => [] }
export const dialog = { showMessageBox: () => (s.asked++, new Promise((ok) => (s.answer = ok))) }
export const Menu = {}, Tray = class {}, Notification = class { static isSupported() { return false } }`,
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
const { keepRunning } = await import('./tray.ts')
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
