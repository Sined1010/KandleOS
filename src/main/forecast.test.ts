// The forecast through its own process: electron and the runtime are stand-ins, the child is the real forecastWorker.ts in this process.
import { registerHooks } from 'node:module'
import { EventEmitter } from 'node:events'
import { after, test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm, truncate, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const dir = await mkdtemp(join(tmpdir(), 'kandleos-forecast-'))
type Child = EventEmitter & { postMessage: (m: unknown) => void }
const g = globalThis as unknown as { atLoad?: string; fork: () => Child; delays: number[] }
g.delays = []
const STAND_INS: Record<string, string> = {
  electron: `export const app = { getPath: () => ${JSON.stringify(dir)} }
export const utilityProcess = { fork: () => globalThis.fork() }`,
  // Every quantile of a series is its last close, falling slightly so that main has to sort; a call may be told to take longer.
  'onnxruntime-node': `globalThis.atLoad = process.env.ORT_DISABLE_TELEMETRY
export class Tensor { constructor(type, data, dims) { Object.assign(this, { data, dims }) } }
export const InferenceSession = { create: async () => ({ run: async ({ context, group_ids }) => {
  await new Promise((ok) => setTimeout(ok, globalThis.delays.shift() ?? 0))
  const [n, len] = context.dims
  if (group_ids.data.length !== n) throw new Error('groups')
  return { quantiles: { data: Float32Array.from({ length: n * 64 * 21 }, (_, i) => context.data[(Math.floor(i / 1344) + 1) * len - 1] - (i % 21) / 100) } }
} }) }`
}
registerHooks({
  resolve: (name, context, next) =>
    STAND_INS[name] ? { url: `data:text/javascript,${encodeURIComponent(STAND_INS[name])}`, shortCircuit: true } : next(/^\.\.?\//.test(name) && !/\.\w+$/.test(name) ? `${name}.ts` : name, context)
})
delete process.env.ORT_DISABLE_TELEMETRY

// The worker's side is loaded once (node keeps one copy per file); each fork is a new child in front of it. Messages are copied as between processes.
const port = new EventEmitter() as Child
const children: Child[] = []
port.postMessage = (m) => void children.at(-1)!.emit('message', structuredClone(m))
g.fork = () => {
  const child = new EventEmitter() as Child
  child.postMessage = (m) => void port.emit('message', { data: structuredClone(m) })
  children.push(child)
  return child
}
;(process as unknown as { parentPort: Child }).parentPort = port
await import('./forecastWorker.ts')
// The bundled main has it; node runs the source as a module.
;(globalThis as { __dirname?: string }).__dirname = dir
const { forecast, loadModel } = await import('./forecast.ts')

// An empty file of the model's size: complete for the app, so nothing is downloaded.
const file = join(dir, 'models', 'chronos2-ctx2048-h64.onnx')
await mkdir(join(dir, 'models'))
await writeFile(file, '')
await truncate(file, 481_610_807)
after(() => rm(dir, { recursive: true, force: true }))

const flat = (v: number) => Array.from({ length: 100 }, () => v)
const run = (values: number[]) => forecast(values.map(flat), undefined, () => {})
const medians = (out: number[][][]) => out.map((s) => Math.round(s[0][10]))

test('the runtime is told to send no usage data before it loads', async () => {
  await loadModel(() => {})
  assert.equal(g.atLoad, '1')
})

test('two forecasts at once each get their own answer, in the order asked, also across model calls', async () => {
  const many = Array.from({ length: 20 }, (_, i) => 100 + i)
  g.delays = [60]
  const [a, b] = await Promise.all([run(many), run([7, 8])])
  assert.deepEqual(medians(a), many)
  assert.deepEqual(medians(b), [7, 8])
  assert.equal(a[0].length, 64)
  assert.ok(a[0][0].every((v, i, q) => i === 0 || v >= q[i - 1]))
  assert.equal(children.length, 1)
})

test('a child that dies fails what was waiting, and the next forecast starts a new one', async () => {
  g.delays = [400, 400]
  // Both are still computing at the exit; an answer that comes later belongs to nobody.
  const stuck = run([1])
  const also = run([2])
  await new Promise((ok) => setTimeout(ok, 20))
  children.at(-1)!.emit('exit', 1)
  for (const r of await Promise.allSettled([stuck, also])) assert.match(r.status === 'rejected' ? String(r.reason) : '', /ended unexpectedly/)
  g.delays = []
  assert.deepEqual(medians(await run([5])), [5])
  assert.equal(children.length, 2)
})
