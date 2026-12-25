import test from 'node:test'
import assert from 'node:assert/strict'
import { homedir } from 'node:os'
import { modelsFor } from '../shared/agents.ts'
import { createRemoteOps, stopRunsOf, type RemoteDeps } from './remoteOps.ts'

// What a phone shows for a PC with Ollama and its default model.
const OLLAMA = { provider: 'ollama', model: modelsFor('ollama').deep }

function deps(over: Partial<RemoteDeps> = {}): RemoteDeps & { loads: number; progress?: (share: number) => void; finish?: (ok: boolean) => void } {
  const d: RemoteDeps & { loads: number; progress?: (share: number) => void; finish?: (ok: boolean) => void } = {
    loads: 0,
    forecast: async (series, groups) => [[[(series as number[][]).length, (groups as number[])[0]]]],
    modelReady: async () => true,
    loadModel: (onProgress) => {
      d.loads++
      d.progress = onProgress
      return new Promise((ok, fail) => (d.finish = (good) => (good ? ok(null) : fail(new Error('Prüfsumme falsch')))))
    },
    archive: { add: async () => true, summary: async (key) => ({ key: key ?? 'all' }) },
    agents: {
      status: () => ({ installed: true }),
      keys: () => ({ openai: true }),
      config: () => ({ provider: 'openai' }),
      start: async () => ({ started: 42 }),
      job: () => ({ running: null, last: null }),
      cancel: () => false,
      results: async () => []
    },
    bafin: async () => ({ deals: [], hidden: 0 }),
    paidRun: () => {},
    analysis: analysisDeps().analysis,
    ...over
  }
  return d
}

test('an op outside the list is refused, including the ones that must never come from a phone', async () => {
  const op = createRemoteOps(deps())
  for (const name of ['rm-rf', 'archive.clear', 'archive.settle', 'agents.install', 'agents.remove', 'agents.setKey', 'sync'])
    await assert.rejects(op(name, null, 'dev'), /unknown-op/)
})

test('forecast passes series and groups on, and refuses while the model is missing', async () => {
  assert.deepEqual(await createRemoteOps(deps())('forecast', { series: [[1], [2]], groups: [7, 8] }, 'dev'), [[[2, 7]]])
  await assert.rejects(createRemoteOps(deps({ modelReady: async () => false }))('forecast', { series: [[1]], groups: [0] }, 'dev'), /no-model/)
})

test('model.load starts one download, reports whole percents, and is ready afterwards', async () => {
  let ready = false
  const d = deps({ modelReady: async () => ready })
  const op = createRemoteOps(d)
  await op('model.load', null, 'dev')
  await op('model.load', null, 'dev')
  assert.equal(d.loads, 1)
  d.progress!(0.426)
  assert.deepEqual(await op('model.state', null, 'dev'), { ready: false, pct: 42, error: '' })
  ready = true
  d.finish!(true)
  await new Promise((ok) => setTimeout(ok, 0))
  assert.deepEqual(await op('model.state', null, 'dev'), { ready: true, pct: 100, error: '' })
})

test('a failed download shows its error and can be started again', async () => {
  const d = deps({ modelReady: async () => false })
  const op = createRemoteOps(d)
  await op('model.load', null, 'dev')
  d.finish!(false)
  await new Promise((ok) => setTimeout(ok, 0))
  assert.deepEqual(await op('model.state', null, 'dev'), { ready: false, pct: null, error: 'Prüfsumme falsch' })
  await op('model.load', null, 'dev')
  assert.equal(d.loads, 2)
  assert.deepEqual(await op('model.state', null, 'dev'), { ready: false, pct: 0, error: '' })
})

test('agents.start names the phone as starter and passes "already running" on in words', async () => {
  const by: string[] = []
  const ok = createRemoteOps(deps({ agents: { ...deps().agents, start: async (_req, device) => (by.push(device), { started: 5 }) } }))
  assert.deepEqual(await ok('agents.start', { symbol: 'AAPL' }, 'phone-1'), { started: 5 })
  assert.deepEqual(by, ['phone-1'])
  const busy = createRemoteOps(deps({ agents: { ...deps().agents, start: async () => { throw new Error('Es läuft bereits eine Analyse') } } }))
  await assert.rejects(busy('agents.start', { symbol: 'AAPL' }, 'phone-1'), /Es läuft bereits eine Analyse/)
})

test('agents.start runs with the PC settings, taking only value and forecast from the phone', async () => {
  const reqs: unknown[] = []
  const config = { provider: 'ollama', models: {}, analysts: ['market'], debateRounds: 2, ollamaUrl: 'http://localhost:11434' }
  const agents = { ...deps().agents, config: () => config, start: async (req: unknown) => (reqs.push(req), { started: 1 }) }
  const phone = { symbol: 'AAPL', chronos: { skipped: 'declined' }, analysts: ['news'], debateRounds: 3, ollamaUrl: 'http://evil:1' }
  await createRemoteOps(deps({ agents }))('agents.start', phone, 'phone-1')
  assert.deepEqual(reqs, [
    { symbol: 'AAPL', chronos: { skipped: 'declined' }, provider: 'ollama', deepModel: 'glm-4.7-flash:latest', quickModel: 'qwen3:latest', analysts: ['market'], debateRounds: 2, ollamaUrl: 'http://localhost:11434' }
  ])
  const none = createRemoteOps(deps({ agents: { ...agents, config: () => null } }))
  await assert.rejects(none('agents.start', phone, 'phone-1'), /eingerichtet|set up/)
  assert.equal(reqs.length, 1)
})

test('agents.start sends the LM Studio address from the PC, never from the phone', async () => {
  const reqs: unknown[] = []
  const config = { provider: 'lmstudio', models: {}, analysts: ['market'], debateRounds: 1, lmstudioUrl: 'http://localhost:4321' }
  const agents = { ...deps().agents, config: () => config, start: async (req: unknown) => (reqs.push(req), { started: 1 }) }
  const phone = { symbol: 'AAPL', lmstudioUrl: 'http://evil:1', ollamaUrl: 'http://evil:2' }
  await createRemoteOps(deps({ agents }))('agents.start', phone, 'phone-1')
  // Settings from before this field: no address, the run falls back to LM Studio's default (shared/agents.ts bridgeLlm).
  await createRemoteOps(deps({ agents: { ...agents, config: () => ({ ...config, lmstudioUrl: undefined }) } }))('agents.start', phone, 'phone-1')
  const base = { symbol: 'AAPL', chronos: undefined, provider: 'lmstudio', deepModel: 'qwen/qwen3-30b-a3b', quickModel: 'qwen/qwen3-30b-a3b', analysts: ['market'], debateRounds: 1 }
  assert.deepEqual(reqs, [{ ...base, lmstudioUrl: 'http://localhost:4321' }, base])
})

test('archive.add takes a phone forecast only when it starts in the past and ends within its horizon', async () => {
  const added: unknown[] = []
  const op = createRemoteOps(deps({ archive: { add: async (e) => (added.push(e), true), summary: async () => ({}) } }))
  const now = Math.floor(Date.now() / 1000)
  const day = 86400
  const ok = { timeframe: '1D', baseTime: now - day, times: [now, now + 63 * day] }
  assert.equal(await op('archive.add', ok, 'dev'), true)
  for (const bad of [
    { ...ok, baseTime: now + 30 * day, times: [now + 31 * day] },
    { ...ok, times: [now, now + 400 * day] },
    { ...ok, timeframe: 'evil' },
    { ...ok, times: [] },
    null
  ])
    assert.equal(await op('archive.add', bad, 'dev'), false, JSON.stringify(bad))
  assert.equal(added.length, 1)
})

test('archive.summary takes only a string key', async () => {
  const op = createRemoteOps(deps())
  assert.deepEqual(await op('archive.summary', 'BTCUSDT|1d', 'dev'), { key: 'BTCUSDT|1d' })
  assert.deepEqual(await op('archive.summary', { evil: 1 }, 'dev'), { key: 'all' })
})

test('agents.job passes a numeric start time on and ignores anything else', async () => {
  const asked: (number | undefined)[] = []
  const op = createRemoteOps(deps({ agents: { ...deps().agents, job: (started) => (asked.push(started), null) } }))
  await op('agents.job', 1700, 'dev')
  await op('agents.job', { evil: 1 }, 'dev')
  await op('agents.job', null, 'dev')
  assert.deepEqual(asked, [1700, undefined, undefined])
})

test('events.bafin: German ISINs only', async () => {
  const asked: string[] = []
  const ops = createRemoteOps(deps({ bafin: async (isin: string) => (asked.push(isin), { deals: [{ person: 'A' }], hidden: 2 }) }))
  assert.deepEqual(await ops('events.bafin', 'DE0007164600', 'phone'), { deals: [{ person: 'A' }], hidden: 2 })
  for (const bad of ['US0378331005', 'DE0007164601', '', null, { isin: 'DE0007164600' }]) await assert.rejects(ops('events.bafin', bad, 'phone'))
  assert.deepEqual(asked, ['DE0007164600'])
})

function analysisDeps(over: Record<string, unknown> = {}) {
  const calls: unknown[][] = []
  const rec = (name: string, ret: unknown = null) => (...a: unknown[]) => (calls.push([name, ...a]), ret)
  const analysis = {
    calibrate: () => true,
    start: rec('start', { started: 7 }),
    job: rec('job'),
    cancel: rec('cancel'),
    coverage: rec('coverage', []),
    peers: rec('peers', null),
    list: rec('list', []),
    listFolder: rec('listFolder', []),
    book: rec('book'),
    settle: rec('settle'),
    giveUp: rec('giveUp', true),
    importFromPhone: rec('importFromPhone', { runs: {}, entries: {} }),
    ...over
  }
  return { calls, analysis: analysis as unknown as RemoteDeps['analysis'] }
}

test('analysis.bookText is an unknown op', async () => {
  await assert.rejects(createRemoteOps(deps())('analysis.bookText', 'live', 'dev'), /^Error: unknown-op$/)
})

test('a second analysis.peers or analysis.import of the same phone is busy while the first runs; another phone is served', async () => {
  for (const [name, dep] of [['analysis.peers', 'peers'], ['analysis.import', 'importFromPhone']]) {
    const waiting: { ok(v: unknown): void; fail(e: Error): void }[] = []
    const op = createRemoteOps(deps({ analysis: analysisDeps({ [dep]: () => new Promise((ok, fail) => waiting.push({ ok, fail })) }).analysis }))
    const first = op(name, { symbol: 'AAPL' }, 'phone-1')
    await assert.rejects(op(name, { symbol: 'MSFT' }, 'phone-1'), /^Error: busy$/)
    const other = op(name, { symbol: 'MSFT' }, 'phone-2')
    assert.equal(waiting.length, 2)
    // Its other questions are not held up.
    assert.deepEqual(await op('analysis.list', 'AAPL', 'phone-1'), [])
    // However it ended, the next one is let in.
    waiting[0].fail(new Error('no answer'))
    await assert.rejects(first, /no answer/)
    const next = op(name, { symbol: 'MSFT' }, 'phone-1')
    waiting[1].ok(1)
    waiting[2].ok(2)
    assert.deepEqual([await other, await next], [1, 2])
  }
})

test('lists are read one after the other for a phone, another phone is served; the wait has an end', async (ctx) => {
  ctx.mock.timers.enable({ apis: ['setTimeout'] })
  const asked: string[] = []
  const ends: ((v: unknown) => void)[] = []
  const slow = (arg: unknown) => (asked.push(String(arg)), new Promise((ok) => ends.push(ok)))
  const op = createRemoteOps(deps({ analysis: analysisDeps({ list: slow, listFolder: slow }).analysis }))
  const turn = () => new Promise((ok) => setImmediate(ok))
  const a = op('analysis.list', 'A', 'phone-1')
  const b = op('analysis.listFolder', 'B', 'phone-1')
  const other = op('analysis.list', 'C', 'phone-2')
  await turn()
  assert.deepEqual(asked, ['A', 'C'])
  ends[0](['a'])
  ends[1](['c'])
  assert.deepEqual([await a, await other], [['a'], ['c']])
  await turn()
  assert.deepEqual(asked, ['A', 'C', 'B'])
  // B hangs: the next gives up, is never read, and the one after it still waits for B.
  const late = assert.rejects(op('analysis.list', 'D', 'phone-1'), /^Error: busy$/)
  await turn()
  ctx.mock.timers.tick(10_000)
  await late
  const next = op('analysis.list', 'E', 'phone-1')
  await turn()
  assert.deepEqual(asked, ['A', 'C', 'B'])
  ends[2](['b'])
  await b
  await turn()
  ends[3](['e'])
  assert.deepEqual(await next, ['e'])
  assert.deepEqual(asked, ['A', 'C', 'B', 'E'])
})

test('a file error of analysis.* names no path', async () => {
  const errors = [
    `EACCES: permission denied, open '${homedir()}/.config/kandleos/analysis/AAPL/x.json'`,
    "ENOSPC: no space left on device, rename '/data/a b/x.json.tmp' -> '/data/a b/x.json'",
    String.raw`EPERM: operation not permitted, open 'C:\Users\Max Muster\AppData\Roaming\kandleos\decisions\live\book.jsonl'`,
    String.raw`[Errno 13] Permission denied: 'C:\\Users\\Max Muster\\x'`,
    `spawn ${homedir()}/.config/kandleos/agents/venv/bin/python ENOENT`,
    String.raw`EACCES: denied, open D:\Daten\Max Muster\AppData\x`,
    String.raw`EACCES: denied, open c:\users\max muster\x.json (again)`,
    'EACCES: denied, open file:///C:/Users/Max%20Muster/x',
    String.raw`EACCES: denied, open \\server\Max Muster\x`,
    'EACCES: denied, cwd=/srv/Max Muster/x',
    "EACCES: denied, open '../Max Muster/x'"
  ]
  for (const text of errors) {
    const analysis = { ...analysisDeps().analysis, list: async () => { throw new Error(text) }, job: () => ({ running: null, last: { started: 1, error: text }, now: 5 }) }
    const agents = { ...deps().agents, job: () => ({ running: null, last: { started: 1, error: text }, now: 5 }) }
    const op = createRemoteOps(deps({ analysis, agents }))
    const said = [await op('analysis.list', 'AAPL', 'p').then(() => '', (e: Error) => e.message)]
    // A run that failed while nobody waited: its error is part of an answer.
    for (const job of ['analysis.job', 'agents.job']) {
      const j = (await op(job, 1, 'p')) as { last: { started: number; error: string }; now: number }
      assert.deepEqual([j.last.started, j.now], [1, 5])
      said.push(j.last.error)
    }
    for (const s of said) {
      assert.doesNotMatch(s, /[\\/]|Muster/i)
      assert.match(s, /^(E[A-Z]+: |\[Errno 13\] Permission |spawn ).*…$/)
    }
  }
  // Anything else stays as it is, an address too.
  const plain = 'Keine Antwort von http://localhost:11434/v1 (1/2)'
  await assert.rejects(createRemoteOps(deps({ analysis: { ...analysisDeps().analysis, list: async () => { throw new Error(plain) } } }))('analysis.list', 'AAPL', 'p'), { message: plain })
})

test('no phone hears from which phone a run or an entry came, nor who started a run', async () => {
  const [mine, other] = ['a', 'b'].map((c) => c.repeat(36))
  const run = { id: 'r', from: 'phone', gotAt: 5, device: other }
  const view = { rows: [], entries: [run, { id: 'own' }], settled: [{ id: 'own', h: 5, by: 'phone', device: other }], dropped: [{ id: 'own', h: 20, manual: true, device: other }], lessons: {} }
  const job = { running: { started: 1, by: other }, last: { started: 0, by: mine }, now: 5 }
  const analysis = { ...analysisDeps().analysis, list: async () => [run], listFolder: async () => [run], book: async () => view, settle: async () => view, job: () => job }
  const op = createRemoteOps(deps({ analysis, agents: { ...deps().agents, job: () => job } }))
  const said = []
  for (const name of ['analysis.list', 'analysis.listFolder', 'analysis.book', 'analysis.settle', 'analysis.job', 'agents.job']) said.push(await op(name, 'x', mine))
  assert.equal(JSON.stringify(said).includes(other), false)
  const { device: _, ...rest } = run
  assert.deepEqual(said.slice(1, 3), [[rest], { ...view, entries: [rest, { id: 'own' }], settled: [{ id: 'own', h: 5, by: 'phone' }], dropped: [{ id: 'own', h: 20, manual: true }] }])
  assert.deepEqual(said[4], { running: { started: 1, by: 'phone' }, last: { started: 0, by: mine }, now: 5 })
})

test('analysis.available tells the phone that this PC has the analysis', async () => {
  assert.equal(await createRemoteOps(deps())('analysis.available', null, 'dev'), true)
})

test('analysis.start takes provider, model, server, follow-up and context length from the PC', async () => {
  const { calls, analysis } = analysisDeps()
  const config = { provider: 'ollama', models: {}, followUp: false, ollamaUrl: 'http://localhost:11434', localContext: 32000 }
  const op = createRemoteOps(deps({ analysis, agents: { ...deps().agents, config: () => config } }))
  const phone = { method: 'single', symbols: ['AAPL'], sourceId: 's1', folderId: 'f1', provider: 'ollama', model: 'glm-4.7-flash:latest', serverUrl: 'http://evil', ollamaUrl: 'http://evil', asOf: 1, book: 'replay', followUp: true, calibrate: false, localContext: 262144, companyData: false }
  assert.deepEqual(await op('analysis.start', phone, 'phone-1'), { started: 7 })
  assert.deepEqual(calls, [['start', { method: 'single', symbols: ['AAPL'], sourceId: 's1', folderId: 'f1', provider: 'ollama', model: 'glm-4.7-flash:latest', serverUrl: 'http://localhost:11434', followUp: false, localContext: 32000, calibrate: true }, 'phone-1']])
})

test('analysis.start leaves follow-up out unless the PC turned it off, and lets book test through', async () => {
  const { calls, analysis } = analysisDeps({ calibrate: () => false })
  const op = createRemoteOps(deps({ analysis, agents: { ...deps().agents, config: () => ({ provider: 'ollama', models: {} }) } }))
  await op('analysis.start', { ...OLLAMA, method: 'single', symbols: ['AAPL'], book: 'test' }, 'p')
  await op('analysis.start', { ...OLLAMA, method: 'single', symbols: ['AAPL'], book: 'live' }, 'p')
  const [a, b] = calls.map((c) => c[1] as Record<string, unknown>)
  assert.equal(a.book, 'test')
  assert.equal('followUp' in a, false)
  assert.equal(a.calibrate, false)
  assert.equal('book' in b, false)
  // A PC store from before the setting: the standard length.
  assert.equal(a.localContext, 16000)
})

test('agents.config names the model in use, so a phone with other defaults shows and sends the PC\'s', async () => {
  const ask = (config: unknown) => createRemoteOps(deps({ agents: { ...deps().agents, config: () => config } }))('agents.config', undefined, 'phone-1')
  const own = { google: { deep: 'mine', quick: 'mine-2' } }
  assert.deepEqual(await ask({ provider: 'anthropic', models: own }), { provider: 'anthropic', models: { ...own, anthropic: modelsFor('anthropic') } })
  assert.deepEqual(await ask({ provider: 'google', models: own }), { provider: 'google', models: own })
  assert.equal(await ask(null), null)
})

test('analysis.start refuses when the PC has another AI than the phone showed: the run could now cost money', async () => {
  const { calls, analysis } = analysisDeps()
  const op = createRemoteOps(deps({ analysis, agents: { ...deps().agents, config: () => ({ provider: 'anthropic', models: { anthropic: { deep: 'claude-opus-5-5', quick: 'x' } } }) } }))
  const req = { method: 'single', symbols: ['AAPL'] }
  for (const shown of [{ provider: 'lmstudio', model: 'claude-opus-5-5' }, { provider: 'anthropic', model: 'claude-fable-5-2' }, {}])
    await assert.rejects(op('analysis.start', { ...req, ...shown }, 'p'), /andere KI|different AI/)
  assert.equal(calls.length, 0)
  await op('analysis.start', { ...req, provider: 'anthropic', model: 'claude-opus-5-5' }, 'p')
  assert.equal(calls.length, 1)
})

test('analysis.start without PC setup says so', async () => {
  const { calls, analysis } = analysisDeps()
  const op = createRemoteOps(deps({ analysis, agents: { ...deps().agents, config: () => null } }))
  await assert.rejects(op('analysis.start', { method: 'single', symbols: ['AAPL'] }, 'p'), /KI-Analyse am PC noch nicht eingerichtet|AI analysis not set up on the PC yet/)
  assert.equal(calls.length, 0)
})

test('analysis ops pass only what they need and take no asOf from the phone', async () => {
  const { calls, analysis } = analysisDeps()
  const op = createRemoteOps(deps({ analysis }))
  await op('analysis.job', 1700, 'p')
  await op('analysis.job', { evil: 1 }, 'p')
  await op('analysis.coverage', { method: 'single', symbols: ['AAPL'], asOf: 5 }, 'p')
  await op('analysis.peers', { symbol: 'AAPL', asOf: 5, evil: 1 }, 'p')
  await op('analysis.list', 'AAPL', 'p')
  await op('analysis.listFolder', 'f1', 'p')
  await op('analysis.book', 'test', 'p')
  await op('analysis.settle', 'test', 'p')
  await op('analysis.giveUp', { kind: 'test', id: 'a1', extra: 1 }, 'p')
  await op('analysis.cancel', 1700, 'p')
  await op('analysis.import', { runs: [], books: {} }, 'p')
  assert.deepEqual(calls, [
    ['job', 1700], ['job', undefined], ['coverage', 'single', ['AAPL']], ['peers', 'AAPL'], ['list', 'AAPL'], ['listFolder', 'f1'],
    ['book', 'test'], ['settle', 'test'], ['giveUp', 'test', 'a1', 'p'], ['cancel', 1700],
    ['importFromPhone', { runs: [], books: {} }, 'p']
  ])
})

test('analysis.start sends a custom LM Studio address as serverUrl, the field the own analysis reads', async () => {
  const { calls, analysis } = analysisDeps()
  const op = createRemoteOps(deps({ analysis, agents: { ...deps().agents, config: () => ({ provider: 'lmstudio', models: {}, lmstudioUrl: 'http://192.168.1.5:4321' }) } }))
  await op('analysis.start', { provider: 'lmstudio', model: modelsFor('lmstudio').deep, method: 'single', symbols: ['AAPL'] }, 'p')
  const sent = calls[0][1] as Record<string, unknown>
  assert.equal(sent.serverUrl, 'http://192.168.1.5:4321')
  assert.equal('lmstudioUrl' in sent, false)
})

test('analysis.start passes the hand-made list of peers only for the method peers', async () => {
  const { calls, analysis } = analysisDeps()
  const op = createRemoteOps(deps({ analysis, agents: { ...deps().agents, config: () => ({ provider: 'ollama', models: {} }) } }))
  const list = ['MSFT', 'IBM', 'DELL']
  await op('analysis.start', { ...OLLAMA, method: 'peers', symbols: ['AAPL'], peers: list }, 'p')
  await op('analysis.start', { ...OLLAMA, method: 'rating', symbols: ['AAPL'], peers: list }, 'p')
  const [a, b] = calls.map((c) => c[1] as Record<string, unknown>)
  assert.deepEqual(a.peers, list)
  assert.equal('peers' in b, false)
})

test('cancel names the run and says whether it stopped it; a 1.1 phone names none and stops what is running', async () => {
  for (const kind of ['agents', 'analysis'] as const) {
    const got: unknown[] = []
    let running: { started: number; by: string } | null = { started: 7, by: 'p' }
    const part = { job: () => ({ running, last: null, now: 1 }), cancel: (started?: number) => (got.push(started), started === running?.started) }
    const op = createRemoteOps(deps({ agents: { ...deps().agents, ...(kind === 'agents' && part) }, analysis: { ...analysisDeps().analysis, ...(kind === 'analysis' && part) } }))
    assert.equal(await op(`${kind}.cancel`, 7, 'p'), true)
    assert.equal(await op(`${kind}.cancel`, 3, 'p'), false)
    assert.equal(await op(`${kind}.cancel`, { evil: 1 }, 'p'), false)
    assert.equal(await op(`${kind}.cancel`, undefined, 'p'), true)
    assert.equal(await op(`${kind}.cancel`, null, 'p'), true)
    running = null
    assert.equal(await op(`${kind}.cancel`, null, 'p'), false)
    assert.deepEqual(got, [7, 3, 7, 7])
  }
})

test('what a failed run cost reaches the phone, also behind an error with a path', async () => {
  const error = `ENOSPC: no space left on device, write '${homedir()}/a b/x.json'\nBereits verbrauchte Tokens (werden berechnet): 7 ein, 3 aus`
  const analysis = { ...analysisDeps().analysis, job: () => ({ running: null, last: { started: 1, error }, now: 5 }) }
  const j = (await createRemoteOps(deps({ analysis }))('analysis.job', 1, 'p')) as { last: { error: string } }
  assert.equal(j.last.error, 'ENOSPC: no space left on device, write …\nBereits verbrauchte Tokens (werden berechnet): 7 ein, 3 aus')
})

test('the PC is told of every run a phone starts with a paid AI, never of a local or a refused one', async () => {
  const told: unknown[][] = []
  const paidRun = (...a: unknown[]) => void told.push(a)
  const ops = (config: object, start = async () => ({ started: 1 })) => {
    const { analysis } = analysisDeps({ start })
    return createRemoteOps(deps({ analysis, paidRun, agents: { ...deps().agents, config: () => config, start } }))
  }
  const cloud = { provider: 'anthropic', model: modelsFor('anthropic').deep }
  const run = { method: 'rating', symbols: ['AAPL'] }
  await ops({ provider: 'anthropic' })('analysis.start', { ...cloud, ...run }, 'p')
  await ops({ provider: 'anthropic' })('agents.start', { symbol: 'MSFT' }, 'p')
  await ops({ provider: 'ollama' })('analysis.start', { ...OLLAMA, ...run }, 'p')
  await ops({ provider: 'ollama' })('agents.start', { symbol: 'MSFT' }, 'p')
  const busy = ops({ provider: 'anthropic' }, async () => Promise.reject(new Error('busy')))
  await assert.rejects(busy('analysis.start', { ...cloud, ...run }, 'p'))
  await assert.rejects(busy('agents.start', { symbol: 'MSFT' }, 'p'))
  assert.deepEqual(told, [['p', ['AAPL']], ['p', ['MSFT']]])
})

test('removing a phone stops the run it started, no other one', () => {
  const got: unknown[] = []
  const of = (running: { started: number; by: string } | null) => ({ job: () => ({ running, last: null, now: 1 }), cancel: (started: number) => (got.push(started), true) })
  stopRunsOf('p', of({ started: 1, by: 'pc' }), of({ started: 2, by: 'q' }), of(null), of({ started: 3, by: 'p' }))
  assert.deepEqual(got, [3])
})

// ── Security audit 25.12.: what one phone may cost the PC and the others ──

test('agents.start refuses when the phone showed another AI than the PC runs now, and runs when it names the same or none', async () => {
  const reqs: unknown[] = []
  const agents = { ...deps().agents, config: () => ({ provider: 'openai' }), start: async (req: unknown) => (reqs.push(req), { started: 1 }) }
  const op = createRemoteOps(deps({ agents }))
  const { deep, quick } = modelsFor('openai')
  const same = { symbol: 'AAPL', provider: 'openai', deepModel: deep, quickModel: quick }
  for (const other of [{ provider: 'ollama' }, { deepModel: 'x' }, { quickModel: 'x' }]) await assert.rejects(op('agents.start', { ...same, ...other }, 'a'), /andere KI|different AI|another AI/)
  assert.equal(reqs.length, 0)
  await op('agents.start', same, 'a')
  await op('agents.start', { symbol: 'AAPL' }, 'a')
  assert.equal(reqs.length, 2)
})

test('forecasts, reports and BaFin requests of one phone run one after the other; another phone does not wait', async () => {
  let running = 0
  let most = 0
  const slow = async () => {
    most = Math.max(most, ++running)
    await new Promise((ok) => setTimeout(ok, 5))
    running--
    return []
  }
  const op = createRemoteOps(deps({ forecast: slow, bafin: slow, agents: { ...deps().agents, results: slow } }))
  const isins = ['DE0007164600', 'DE0007236101', 'DE0008404005']
  for (const [name, args] of [['forecast', [null, null, null]], ['agents.results', ['A', 'B', 'C']], ['events.bafin', isins]] as const) {
    most = 0
    await Promise.all(args.map((a) => op(name, a, 'a')))
    assert.equal(most, 1, name)
  }
  most = 0
  await Promise.all([op('forecast', null, 'a'), op('forecast', null, 'b')])
  assert.equal(most, 2)
})

test('the PC asks BaFin once per ISIN in ten minutes, but again after a failure', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 1_000_000 })
  let asked = 0
  const op = createRemoteOps(deps({ bafin: async () => { if (++asked === 1) throw new Error('down'); return { deals: [], hidden: asked } } }))
  await assert.rejects(op('events.bafin', 'DE0007164600', 'a'), /down/)
  for (const d of ['a', 'a', 'b']) assert.deepEqual(await op('events.bafin', 'DE0007164600', d), { deals: [], hidden: 2 })
  t.mock.timers.tick(11 * 60_000)
  await op('events.bafin', 'DE0007164600', 'a')
  assert.equal(asked, 3)
})

test('archive.add names the phone, and takes the 64 trading days or hours of a stock', async () => {
  const added: unknown[] = []
  const op = createRemoteOps(deps({ archive: { add: async (_e, device) => (added.push(device), true), summary: async () => ({}) } }))
  const now = Math.floor(Date.now() / 1000)
  assert.equal(await op('archive.add', { timeframe: '1D', baseTime: now, times: [now + 93 * 86400] }, 'dev-a'), true)
  assert.equal(await op('archive.add', { timeframe: '1h', baseTime: now, times: [now + 14 * 86400] }, 'dev-b'), true)
  assert.deepEqual(added, ['dev-a', 'dev-b'])
})
