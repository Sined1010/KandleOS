import test from 'node:test'
import assert from 'node:assert/strict'
import { switchPc, usePcStatus } from '../renderer/src/lib/pcStatus.ts'
import { onPairedPc, trimSeries, waitForModel, waitForRun, type Call } from './remote.ts'

const noSleep = async () => {}
/** A fake PC answering each call with the next entry; an Error entry is thrown. */
function scripted(answers: Record<string, unknown[]>): Call & { calls: string[] } {
  const calls: string[] = []
  const fn = (async (op: string) => {
    calls.push(op)
    const a = answers[op]?.shift()
    if (a instanceof Error) throw a
    return a ?? null
  }) as Call & { calls: string[] }
  fn.calls = calls
  return fn
}

test('trimSeries keeps the last 2048 values of each series with 7 significant digits', () => {
  const long = Array.from({ length: 3000 }, (_, i) => i + 1 / 3)
  const [a, b] = trimSeries([long, [1 / 3, 67432.123456]])
  assert.equal(a.length, 2048)
  assert.equal(a[0], Number((952 + 1 / 3).toPrecision(7)))
  assert.equal(a.at(-1), 2999.333)
  assert.deepEqual(b, [0.3333333, 67432.12])
})

test('waitForModel starts the download, reports percents and ends when ready', async () => {
  const call = scripted({ 'model.state': [{ ready: false, pct: 10, error: '' }, { ready: false, pct: 80, error: '' }, { ready: true, pct: 100, error: '' }] })
  const seen: number[] = []
  await waitForModel(call, (p) => seen.push(p), noSleep)
  assert.equal(call.calls[0], 'model.load')
  assert.deepEqual(seen, [10, 80, 100])
})

test('waitForModel throws the PC\'s error instead of waiting forever', async () => {
  const call = scripted({ 'model.state': [{ ready: false, pct: 30, error: '' }, { ready: false, pct: null, error: 'Modell-Download beschädigt' }] })
  await assert.rejects(waitForModel(call, () => {}, noSleep), /Modell-Download beschädigt/)
})

test('waitForRun rides out a lost connection and returns how the run ended', async () => {
  const run = (stage: number) => ({ running: { symbol: 'AAPL', started: 7, stage }, last: null })
  const call = scripted({
    'agents.job': [run(1), new Error('offline'), run(2), { running: null, last: { started: 7, symbol: 'AAPL', id: 'x', rating: 'Buy' } }]
  })
  const stages: number[] = []
  const end = await waitForRun(call, 7, (j) => stages.push(j.stage), noSleep)
  assert.deepEqual(stages, [1, 2])
  assert.deepEqual(end, { started: 7, symbol: 'AAPL', id: 'x', rating: 'Buy' })
})

test('waitForRun ignores another run and an older ending', async () => {
  const call = scripted({
    'agents.job': [
      { running: { symbol: 'MSFT', started: 3, stage: 4 }, last: { started: 1, symbol: 'X', error: 'alt' } },
      { running: null, last: { started: 7, symbol: 'AAPL', error: 'Abgebrochen' } }
    ]
  })
  const stages: number[] = []
  const end = await waitForRun(call, 7, (j) => stages.push(j.stage), noSleep)
  assert.deepEqual(stages, [])
  assert.equal(end.error, 'Abgebrochen')
})

test('waitForRun gives up when the PC no longer knows the run (it was restarted)', async () => {
  const none = { running: null, last: null }
  const call = scripted({ 'agents.job': [none, none, none] })
  await assert.rejects(waitForRun(call, 7, () => {}, noSleep), /unterbrochen|interrupted/)
})

test('waitForRun asks for its own run and stops on "Abbrechen" even with the PC off', async () => {
  const args: unknown[] = []
  let polls = 0
  const off: Call = async (_op, a) => {
    args.push(a)
    polls++
    throw new Error('offline')
  }
  await assert.rejects(waitForRun(off, 7, () => {}, noSleep, () => polls >= 3), /Abgebrochen|Canceled/)
  assert.deepEqual(args, [7, 7, 7])
})

test('waitForRun asks analysis.job when told', async () => {
  const call = scripted({ 'analysis.job': [{ running: null, last: { started: 7, symbol: 'AAPL', by: 'p', id: 'a1' } }] })
  const end = await waitForRun(call, 7, () => {}, noSleep, undefined, undefined, 'analysis.job')
  assert.deepEqual(call.calls, ['analysis.job'])
  assert.equal(end.id, 'a1')
})

test('the phone waits out a lost PC', async () => {
  const running = { running: { started: 7, method: 'rating', symbols: ['AAPL'], step: 'model', by: 'p' }, last: null }
  const call = scripted({ 'analysis.job': [null, null, running, { running: null, last: { started: 7, symbol: 'AAPL', by: 'p', id: 'a1' } }] })
  const steps: string[] = []
  const end = await waitForRun<{ started: number; step: string }, { started: number; id?: string; error?: string }>(
    call,
    7,
    (j) => steps.push(j.step),
    noSleep,
    undefined,
    undefined,
    'analysis.job'
  )
  assert.deepEqual(steps, ['model'])
  assert.equal(end.id, 'a1')
  assert.equal(end.error, undefined)
})

test('waitForRun gives up after 3 hours of waiting', async () => {
  let now = 0
  const off: Call = async () => {
    now += 60 * 60 * 1000
    throw new Error('offline')
  }
  await assert.rejects(waitForRun(off, 7, () => {}, noSleep, () => false, () => now), /unterbrochen|interrupted/)
})

/** A run on PC A, followed as api.ts does; `job` answers its polls. */
function followed(job: () => Promise<unknown>) {
  usePcStatus.setState({ state: 'online', pcId: 'A' })
  const sent: [string, string | null][] = []
  const done = onPairedPc(
    async (op, _args, _ms, only, before) => (before?.(), sent.push([op, only]), op === 'analysis.job' ? job() : { started: 7 }),
    usePcStatus,
    () => false,
    async ({ call, start, left }) => {
      const started = await start('analysis.start')
      return waitForRun(call, started, () => {}, () => new Promise((r) => setImmediate(r)), undefined, undefined, 'analysis.job', left)
    }
  )
  return { sent, done }
}
const store = async () => ({ clearPc: async () => {} })
const LEFT = /Nicht mehr mit diesem PC gekoppelt|No longer paired with this PC/

test('unpaired, or paired with another PC: a run on the old one ends at once, also in the middle of a question without an answer', async () => {
  for (const next of [null, 'B']) {
    let asked!: () => void
    const polled = new Promise<void>((r) => (asked = r))
    const { sent, done } = followed(() => (asked(), new Promise(() => {})))
    await polled
    await switchPc(next, store)
    await assert.rejects(done, LEFT)
    assert.deepEqual(sent, [['analysis.start', 'A'], ['analysis.job', 'A']], 'every question names the PC of the run')
  }
})

test('the PC only offline, or found again at a new address: the run is waited for', async () => {
  let n = 0
  const { done } = followed(async () => {
    if (++n === 1) usePcStatus.setState({ state: 'offline' })
    if (n < 5) throw new Error('offline')
    usePcStatus.setState({ state: 'online', pcId: 'A' })
    return { running: null, last: { started: 7, id: 'x' } }
  })
  assert.deepEqual(await done, { started: 7, id: 'x' })
})

/** Only the start of a run on PC A. `turn`: the line reaches the start, which is sent then unless it refuses; `answer`: the PC's word on it. */
function starting() {
  usePcStatus.setState({ state: 'online', pcId: 'A' })
  const sent: string[] = []
  let cancelled = false
  let turn!: () => void
  let answer!: (r: { started: number } | Error) => void
  const inLine = new Promise<void>((r) => (turn = r))
  const answered = new Promise<{ started: number }>((ok, no) => (answer = (r) => (r instanceof Error ? no(r) : ok(r))))
  let cancel!: (op: 'analysis.cancel') => Promise<unknown>
  const done = onPairedPc(
    async (op, _args, _ms, _only, before) => {
      if (op === 'analysis.start') await inLine
      before?.()
      sent.push(op)
      return op === 'analysis.start' ? answered : true
    },
    usePcStatus,
    () => cancelled,
    (pc) => ((cancel = pc.cancel), pc.start('analysis.start'))
  ).then(String, (e: Error) => e.message)
  return { sent, turn, answer, done, press: () => ((cancelled = true), cancel('analysis.cancel')) }
}
const turnOver = () => new Promise((r) => setImmediate(r))

test('"Abbrechen" before the start went out: neither the start nor a cancel is sent (the PC may be running one of its own)', async () => {
  const s = starting()
  await s.press()
  s.turn()
  assert.match(await s.done, /Abgebrochen|Canceled/)
  assert.deepEqual(s.sent, [])
})

test('"Abbrechen" while the PC has not answered the start: told once it took the run or its answer is lost, not when it refused', async () => {
  for (const [word, told] of [[{ started: 7 }, true], [new Error('offline'), true], [new Error('Es läuft bereits eine Analyse'), false]] as const) {
    const s = starting()
    s.turn()
    await turnOver()
    const pressed = s.press()
    await turnOver()
    assert.deepEqual(s.sent, ['analysis.start'])
    s.answer(word)
    await Promise.all([pressed, s.done])
    assert.deepEqual(s.sent, told ? ['analysis.start', 'analysis.cancel'] : ['analysis.start'])
  }
})

test('unpaired while the start waits for its answer: over at once, saying the run may go on; before it went out it is never sent', async () => {
  const out = starting()
  out.turn()
  await turnOver()
  await switchPc(null, store)
  assert.match(await out.done, /läuft dort vielleicht weiter|may still be running there/)
  const inLine = starting()
  await switchPc('B', store)
  assert.equal(await inLine.done, 'not-paired')
  inLine.turn()
  await turnOver()
  assert.deepEqual(inLine.sent, [])
  // Paired with the same PC again before its turn came: the run is over all the same.
  const again = starting()
  await switchPc(null, store)
  assert.equal(await again.done, 'not-paired')
  await switchPc('A', store)
  again.turn()
  await turnOver()
  assert.deepEqual(again.sent, [])
})
