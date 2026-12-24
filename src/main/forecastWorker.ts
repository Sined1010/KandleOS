// The forecast model in a process of its own (started by forecast.ts): the runtime computes in one go without letting
// go of its thread, which froze the whole window for seconds while it ran in the main process.
import type { InferenceSession } from 'onnxruntime-node'

// ONNX Runtime sends usage data to Microsoft by default on Linux and macOS; it reads this once, when it loads (docs/Privacy.md there).
process.env.ORT_DISABLE_TELEMETRY = '1'

export interface ForecastJob {
  id: number
  /** The model file, complete and checked by main. */
  file: string
  /** One entry per model call, series side by side in `context`, one group id per series; none only loads the model. */
  calls: { context: Float32Array; groups: number[] }[]
}
/** Per model call the raw quantiles as the model returns them. */
export type ForecastAnswer = { id: number } & ({ quantiles: Float32Array[] } | { error: string })

const port = process.parentPort
let session: Promise<InferenceSession> | null = null

async function compute({ file, calls }: ForecastJob): Promise<Float32Array[]> {
  const ort = await import('onnxruntime-node')
  session ??= ort.InferenceSession.create(file).catch((e) => {
    session = null
    throw e
  })
  const s = await session
  const out: Float32Array[] = []
  for (const { context, groups } of calls) {
    const res = await s.run({
      context: new ort.Tensor('float32', context, [groups.length, context.length / groups.length]),
      group_ids: new ort.Tensor('int64', BigInt64Array.from(groups, (g) => BigInt(g)), [groups.length])
    })
    out.push(res.quantiles.data as Float32Array)
  }
  return out
}

port.on('message', ({ data }: { data: ForecastJob }) => {
  const answer = (a: ForecastAnswer) => port.postMessage(a)
  compute(data).then(
    (quantiles) => answer({ id: data.id, quantiles }),
    (e) => answer({ id: data.id, error: e instanceof Error ? e.message : String(e) })
  )
})
