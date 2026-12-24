import test from 'node:test'
import assert from 'node:assert/strict'
import { switchPc, usePcStatus } from '../renderer/src/lib/pcStatus.ts'
import { t } from '../shared/i18n.ts'
import { goesOn, onPairedPc, PC_LOST, seenEnd, trimSeries, waitForModel, waitForRun, type Call } from './remote.ts'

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
  // How far it got nobody knows: it may be billed, unless its model is on the PC itself.
  const cost = t('Eine fehlgeschlagene Anfrage kann beim Anbieter trotzdem Geld kosten.')
  await assert.rejects(waitForRun(call, 7, () => {}, noSleep), { message: `${t('Die Analyse am PC wurde unterbrochen')}\n${cost}` })
  const local = scripted({ 'agents.job': [none, none, none] })
  await assert.rejects(waitForRun(local, 7, () => {}, noSleep, undefined, undefined, undefined, true), { message: t('Die Analyse am PC wurde unterbrochen') })
})

test('waitForRun asks for its own run', async () => {
  const args: unknown[] = []
  const pc: Call = async (_op, a) => {
    if (args.push(a) < 3) throw new Error('offline')
    return { running: null, last: { started: 7 } }
  }
  await waitForRun(pc, 7, () => {}, noSleep)
  assert.deepEqual(args, [7, 7, 7])
})

test('waitForRun asks analysis.job when told', async () => {
  const call = scripted({ 'analysis.job': [{ running: null, last: { started: 7, symbol: 'AAPL', by: 'p', id: 'a1' } }] })
  const end = await waitForRun(call, 7, () => {}, noSleep, undefined, 'analysis.job')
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
  await assert.rejects(waitForRun(off, 7, () => {}, noSleep, () => now), /unterbrochen|interrupted/)
})

const me = async () => 'phone-1'
/** A run on PC A, followed as api.ts does; `job` answers its polls. */
function followed(job: () => Promise<unknown>) {
  usePcStatus.setState({ state: 'online', pcId: 'A' })
  const sent: [string, string | null][] = []
  const done = onPairedPc(
    async (op, _args, _ms, only, before) => (before?.(), sent.push([op, only]), op === 'analysis.job' ? job() : { started: 7 }),
    usePcStatus,
    () => false,
    me,
    async ({ call, start, left }) => {
      const started = await start('analysis.start')
      return waitForRun(call, started, () => {}, () => new Promise((r) => setImmediate(r)), undefined, 'analysis.job', left)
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

/** Only the start of a run on PC A. `turn`: the line reaches the start, which is sent then unless it refuses; `answer`: the PC's word on it; `by`: whose run is there after. */
function starting(by = 'phone-1') {
  usePcStatus.setState({ state: 'online', pcId: 'A' })
  const sent: string[] = []
  const named: unknown[] = []
  let cancelled = false
  let turn!: () => void
  let answer!: (r: { started: number } | Error) => void
  const inLine = new Promise<void>((r) => (turn = r))
  const answered = new Promise<{ started: number }>((ok, no) => (answer = (r) => (r instanceof Error ? no(r) : ok(r))))
  let cancel!: (op: 'analysis.cancel') => Promise<unknown>
  const done = onPairedPc(
    async (op, args, _ms, _only, before) => {
      if (op === 'analysis.start') await inLine
      before?.()
      sent.push(op)
      if (op === 'analysis.cancel') named.push(args)
      return op === 'analysis.start' ? answered : op === 'analysis.job' ? { running: { started: 9, by }, last: null } : true
    },
    usePcStatus,
    () => cancelled,
    me,
    (pc) => ((cancel = pc.cancel), pc.start('analysis.start'))
  ).then(String, (e: Error) => e.message)
  return { sent, named, turn, answer, done, press: () => ((cancelled = true), cancel('analysis.cancel')) }
}
const turnOver = () => new Promise((r) => setImmediate(r))

test('"Abbrechen" before the start went out: neither the start nor a cancel is sent (the PC may be running one of its own)', async () => {
  const s = starting()
  await s.press()
  s.turn()
  assert.match(await s.done, /Abgebrochen|Canceled/)
  assert.deepEqual(s.sent, [])
})

test('"Abbrechen" while the PC has not answered the start: told once it took the run, or its answer is lost and a run of this phone is there; never for another one', async () => {
  const cancel = 'analysis.cancel'
  for (const [word, by, then, named] of [
    [{ started: 7 }, 'phone-1', [cancel], [7]],
    [new Error('offline'), 'phone-1', ['analysis.job', cancel], [9]],
    [new Error('offline'), 'pc', ['analysis.job'], []],
    [new Error('Es läuft bereits eine Analyse'), 'phone-1', [], []]
  ] as const) {
    const s = starting(by)
    s.turn()
    await turnOver()
    const pressed = s.press()
    await turnOver()
    assert.deepEqual(s.sent, ['analysis.start'])
    s.answer(word)
    await Promise.all([pressed, s.done])
    assert.deepEqual([s.sent, s.named], [['analysis.start', ...then], named])
    if (word instanceof Error && word.message === 'offline') assert.equal(await s.done, t(PC_LOST))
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

/** A run on PC A that is under way; `stop` answers its cancel, `job` its polls. `list`: what api.ts does once the run's end is known. */
async function underWay(stop: () => Promise<unknown>, job: () => unknown, list?: () => Promise<void>) {
  usePcStatus.setState({ state: 'online', pcId: 'A' })
  const cancels: unknown[] = []
  let cancel!: () => Promise<unknown>
  let lost!: () => boolean
  let failed: unknown
  let polled!: () => void
  const first = new Promise<void>((r) => (polled = r))
  const done = onPairedPc(
    async (op, args, _ms, _only, before) => {
      if (op === 'agents.cancel') await turnOver()
      before?.()
      if (op === 'agents.start') return { started: 7 }
      if (op === 'agents.cancel') return cancels.push(args), stop()
      polled()
      return job()
    },
    usePcStatus,
    () => false,
    me,
    async (pc) => {
      cancel = () => pc.cancel('agents.cancel')
      lost = pc.lost
      const started = await pc.start('agents.start')
      const end = await waitForRun(pc.call, started, () => {}, turnOver as () => Promise<void>, undefined, 'agents.job', pc.left)
      pc.ended()
      await Promise.race([list?.(), pc.left])
      if (end.error) throw new Error(end.error)
      return end.id
    }
  ).then((id) => `done ${id}`, (e: Error) => ((failed = e), e.message))
  await first
  // `lost`: the background check stays; `goesOn`: the end counts as no cancel.
  return { cancels, done, cancel, after: () => ({ lost: lost(), goesOn: goesOn(failed) }) }
}
const RUNS = { running: { started: 7 }, last: null }
const DONE = { running: null, last: { started: 7, id: 'x' } }

test('"Abbrechen" of a run on the PC: canceled only on the PC\'s word; unreachable says the run may go on and cost', async () => {
  const stopped = await underWay(async () => true, () => RUNS)
  await stopped.cancel()
  assert.equal(await stopped.done, t('Abgebrochen'))
  assert.deepEqual(stopped.cancels, [7], 'names the run')
  assert.deepEqual(stopped.after(), { lost: false, goesOn: false })
  const lost = await underWay(async () => { throw new Error('offline') }, () => RUNS)
  await lost.cancel()
  assert.equal(await lost.done, t(PC_LOST))
  assert.equal(lost.cancels.length, 1, 'not tried again')
  assert.deepEqual(lost.after(), { lost: true, goesOn: true })
  const left = await underWay(async () => true, () => RUNS)
  await switchPc(null, store)
  await left.done
  assert.deepEqual(left.after(), { lost: false, goesOn: true }, 'no pairing left to ask with')
})

test('"Abbrechen" too late: the result of the run counts', async () => {
  let over = false
  const s = await underWay(async () => (over = true, false), () => (over ? DONE : RUNS))
  await s.cancel()
  assert.equal(await s.done, 'done x')
})

test('a 1.1 PC stops whatever runs and says nothing: the end of the run tells, and nothing is sent once that is known', async () => {
  let killed = false
  const old = await underWay(async () => (killed = true, null), () => (killed ? { running: null, last: { started: 7, error: 'Abgebrochen' } } : RUNS))
  await old.cancel()
  assert.equal(await old.done, 'Abgebrochen')
  // Its end is known, only the result is still loading: a cancel now would hit the next run there.
  let loaded!: () => void
  const late = await underWay(async () => null, () => DONE, () => new Promise((r) => (loaded = r)))
  await turnOver()
  await turnOver()
  await late.cancel()
  loaded()
  assert.equal(await late.done, 'done x')
  assert.deepEqual(late.cancels, [])
})

test('a run that ends while the app is in the background stays with the background check, which reports it, until the app is open again', async () => {
  let off = 0
  const unwatch = async () => void off++
  let back = () => {}
  const doc = { visibilityState: 'hidden', addEventListener: (_: string, f: () => void) => (back = f) }
  Object.assign(globalThis, { document: doc })
  await seenEnd(unwatch)
  assert.equal(off, 0)
  back()
  assert.equal(off, 1)
  doc.visibilityState = 'visible'
  await seenEnd(unwatch)
  assert.equal(off, 2)
})
