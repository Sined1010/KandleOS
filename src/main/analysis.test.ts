// A paid run whose file cannot be written, as the app runs it; electron, the prices and the model are stand-ins.
import { registerHooks } from 'node:module'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const dir = await mkdtemp(join(tmpdir(), 'kandleos-analysis-'))
const REPORT = 'The paid report.'
const g = globalThis as unknown as { modelFetch: () => Promise<unknown> }
g.modelFetch = async () => new Response(JSON.stringify({ content: [{ type: 'text', text: REPORT }], stop_reason: 'end_turn', usage: { input_tokens: 9, output_tokens: 3 } }), { status: 200 })
const ELECTRON = `
export const app = { getPath: () => ${JSON.stringify(dir)}, on: () => {}, getVersion: () => '1.2.0', isPackaged: false, getAppPath: () => ${JSON.stringify(dir)} }
export const safeStorage = { isEncryptionAvailable: () => false }
export const BrowserWindow = { getAllWindows: () => [] }
export const ipcMain = { handle: () => {}, on: () => {} }
export const net = { fetch: () => globalThis.modelFetch() }
export const dialog = {}, session = {}, shell = {}, utilityProcess = {}`
registerHooks({
  resolve: (name, context, next) =>
    name === 'electron' ? { url: `data:text/javascript,${encodeURIComponent(ELECTRON)}`, shortCircuit: true } : next(/^\.\.?\//.test(name) && !/\.\w+$/.test(name) ? `${name}.ts` : name, context)
})
const { setHttp } = await import('../data/http.ts')
const { analysisRoot, jobView, list, startRun } = await import('./analysis.ts')

const DAY = 86400_000
const bars = Array.from({ length: 400 }, (_, i) => {
  const time = (Math.floor(Date.now() / DAY) - 399 + i) * DAY
  const c = 100 + 10 * Math.sin(i / 7)
  return [time, String(c), String(c + 1), String(c - 1), String(c), '10', time + DAY - 1]
})

test('a report that cannot be saved is still listed, says so, and is saved once the folder can be written', async () => {
  try {
    await mkdir(join(dir, 'agents'), { recursive: true })
    await writeFile(join(dir, 'agents', 'keys.json'), JSON.stringify({ anthropic: 'made-up-for-this-test' }))
    setHttp(async () => ({ status: 200, ok: true, json: async () => bars, text: async () => '', setCookies: [] }))
    // A file where the value's folder goes.
    const blocked = join(analysisRoot(), 'ETHUSDT')
    await mkdir(analysisRoot(), { recursive: true })
    await writeFile(blocked, '')

    const { started } = startRun({ method: 'technical', symbols: ['ETHUSDT'], provider: 'anthropic', model: 'claude-opus-5-6', followUp: false }, 'pc')
    while (jobView().running) await new Promise((ok) => setTimeout(ok, 10))
    const end = jobView(started).last
    assert.equal(end?.error, undefined)

    const [kept, ...more] = await list('ETHUSDT')
    assert.deepEqual([kept?.id, more.length], [end?.id, 0])
    assert.match(kept.report, /The paid report\./)
    assert.match(kept.report, /noch nicht gespeichert|not saved yet/)

    await rm(blocked)
    const [saved, ...rest] = await list('ETHUSDT')
    assert.deepEqual([saved?.id, rest.length], [end?.id, 0])
    assert.doesNotMatch(saved.report, /noch nicht gespeichert|not saved yet/)
    assert.deepEqual(await readdir(blocked), [`${end?.id}.json`])
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
