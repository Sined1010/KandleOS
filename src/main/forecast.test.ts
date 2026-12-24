// The runtime of the forecast sends usage data to Microsoft on Linux unless told not to before it loads; electron and the runtime are stand-ins.
import { registerHooks } from 'node:module'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm, truncate, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const dir = await mkdtemp(join(tmpdir(), 'kandleos-forecast-'))
const g = globalThis as unknown as { atLoad?: string }
const STAND_INS: Record<string, string> = {
  electron: `export const app = { getPath: () => ${JSON.stringify(dir)} }`,
  'onnxruntime-node': 'globalThis.atLoad = process.env.ORT_DISABLE_TELEMETRY; export const InferenceSession = { create: async () => ({}) }'
}
registerHooks({
  resolve: (name, context, next) =>
    STAND_INS[name] ? { url: `data:text/javascript,${encodeURIComponent(STAND_INS[name])}`, shortCircuit: true } : next(/^\.\.?\//.test(name) && !/\.\w+$/.test(name) ? `${name}.ts` : name, context)
})
delete process.env.ORT_DISABLE_TELEMETRY
const { loadModel } = await import('./forecast.ts')

test('the runtime is told to send no usage data before it loads', async () => {
  // An empty file of the model's size: complete for the app, so nothing is downloaded.
  const file = join(dir, 'models', 'chronos2-ctx2048-h64.onnx')
  await mkdir(join(dir, 'models'))
  await writeFile(file, '')
  await truncate(file, 481_610_807)
  try {
    await loadModel(() => {})
    assert.equal(g.atLoad, '1')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
