import test, { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { netError, type Http, type HttpInit } from '../data/http.ts'
import { fromB64url, openEnvelope, sealEnvelope, toB64url, type Envelope, type PairingCode } from '../shared/link.ts'
import { createLinkClient, noAnswer, Offline, watchReach, type Pairing } from './linkClient.ts'
import { msUntil } from './testClock.ts'

const devKey = new Uint8Array(32).fill(3)
const paired: Pairing = { pcId: 'pc', pcName: 'Desktop', addrs: ['10.0.0.1', '10.0.0.2'], port: 47321, deviceId: 'dev', key: toB64url(devKey), lastCtr: 0 }

/** A fake PC: answers hello on the addresses in `up`, records every request. */
function fakePc(up: string[], answer: (env: Envelope) => Promise<unknown> = async (env) => {
  const o = await openEnvelope(devKey, env, 0, 'req')
  return o.ok ? sealEnvelope(devKey, 'dev', { ctr: o.body.ctr, res: { pcNow: 1 } }, 'res') : null
}) {
  const calls: string[] = []
  const http: Http = async (url: string, init: HttpInit) => {
    calls.push(url)
    if (!up.some((a) => url.includes(a))) throw new Error('unreachable')
    const out = await answer(JSON.parse(init.body!))
    return { status: 200, ok: true, json: async () => out, text: async () => JSON.stringify(out), setCookies: [] }
  }
  return { http, calls }
}

function client(http: Http, start: Pairing | null = paired) {
  let stored = start
  let removed = 0
  const c = createLinkClient({
    http,
    load: async () => stored,
    save: async (p) => void (stored = p),
    onRemoved: async () => {
      removed++
      stored = null
    }
  })
  return { c, stored: () => stored, removed: () => removed }
}

test('call falls back to the next address and remembers the one that answered', async () => {
  const pc = fakePc(['10.0.0.2'])
  const { c, stored } = client(pc.http)
  assert.deepEqual(await c.call('hello'), { pcNow: 1 })
  assert.deepEqual(pc.calls, ['http://10.0.0.1:47321/k', 'http://10.0.0.2:47321/k'])
  assert.deepEqual(stored()!.addrs, ['10.0.0.2', '10.0.0.1'])
  assert.ok(stored()!.lastCtr > 0)
})

test('no address answers → offline', async () => {
  const { c } = client(fakePc([]).http)
  await assert.rejects(c.call('hello'), (e) => /offline/.test((e as Error).message) && noAnswer(e))
  // An error in the PC's own words is an answer.
  assert.deepEqual(['not-paired', 'removed', 'unknown-op', 'Es läuft bereits eine Analyse'].map((m) => noAnswer(new Error(m))), [true, true, true, false])
})

test('a sealed "removed" unpairs exactly once and stops all further requests', async (ctx) => {
  const pc = fakePc(['10.0.0.1'], async (env) => {
    const o = await openEnvelope(devKey, env, 0, 'req')
    return sealEnvelope(devKey, 'dev', { ctr: o.ok ? o.body.ctr : 0, error: 'removed' }, 'res')
  })
  const { c, removed } = client(pc.http)
  await assert.rejects(timed(ctx, () => c.call('hello')), /removed/)
  await assert.rejects(c.call('hello'), /not-paired/)
  assert.equal(removed(), 1)
  assert.equal(pc.calls.length, 1)
})

test('a plaintext "unknown-device" (another PC on the old address, or a forger) does not unpair', async () => {
  const pc = fakePc(['10.0.0.1'], async () => ({ error: 'unknown-device' }))
  const { c, removed, stored } = client(pc.http)
  await assert.rejects(c.call('hello'), /offline/)
  assert.equal(removed(), 0)
  assert.ok(stored())
})

test('a reply that does not belong to the request (wrong counter) is refused', async () => {
  const pc = fakePc(['10.0.0.1'], async (env) => {
    const o = await openEnvelope(devKey, env, 0, 'req')
    return sealEnvelope(devKey, 'dev', { ctr: o.ok ? o.body.ctr + 1 : 0, res: 'forged' }, 'res')
  })
  const { c } = client(pc.http)
  await assert.rejects(c.call('hello'), /offline/)
})

test('calls made at the same time go one after another, each with its own counter', async () => {
  // Like the real PC: a counter not above the last one gets no answer.
  let last = 0
  const pc = fakePc(['10.0.0.1'], async (env) => {
    const o = await openEnvelope(devKey, env, last, 'req')
    if (!o.ok) return null
    last = o.body.ctr
    return sealEnvelope(devKey, 'dev', { ctr: o.body.ctr, res: o.body.op }, 'res')
  })
  const { c } = client(pc.http)
  assert.deepEqual(await Promise.all([c.call('hello'), c.call('keys'), c.call('sync')]), ['hello', 'keys', 'sync'])
})

test('a failed call does not block the next one', async () => {
  let up = false
  const pc = fakePc(['10.0.0.1'], async (env) => {
    const o = await openEnvelope(devKey, env, 0, 'req')
    return up && o.ok ? sealEnvelope(devKey, 'dev', { ctr: o.body.ctr, res: 'ok' }, 'res') : null
  })
  const { c } = client(pc.http)
  await assert.rejects(c.call('hello'), /offline/)
  up = true
  assert.equal(await c.call('hello'), 'ok')
})

test('pair stores the device key from the PC and returns the stock keys', async () => {
  const pairKey = new Uint8Array(32).fill(9)
  const code: PairingCode = { v: 1, pc: 'pc', name: 'Desktop', addrs: ['192.168.1.2'], port: 47321, key: toB64url(pairKey), exp: 0 }
  const keys = { finnhub: 'fh', alpaca: null, stockSource: 'yahoo', yahooExtra: false }
  const pc = fakePc(['192.168.1.2'], async (env) => {
    const o = await openEnvelope(pairKey, env, 0, 'req')
    if (!o.ok || o.body.op !== 'pair' || o.body.name !== 'Pixel 8') return null
    return sealEnvelope(pairKey, 'pair', { ctr: o.body.ctr, deviceId: 'dev-9', deviceKey: toB64url(devKey), pcId: 'pc', pcName: 'Desktop', keys }, 'res')
  })
  const { c, stored } = client(pc.http, null)
  const out = await c.pair(code, 'Pixel 8')
  assert.deepEqual(out.keys, keys)
  assert.equal(stored()!.deviceId, 'dev-9')
  assert.deepEqual(fromB64url(stored()!.key), devKey)
})

test('call hands its time limit to http; without one it is 4 s, as for the hello before a long call', async (ctx) => {
  const pc = fakePc(['10.0.0.1'])
  const limits: (number | undefined)[] = []
  const http: Http = (url, init) => {
    limits.push(init.timeoutMs)
    return pc.http(url, init)
  }
  const { c } = client(http)
  await timed(ctx, async () => (await c.call('forecast', 1, 120_000), c.call('hello')))
  assert.deepEqual(limits, [4000, 120_000, 4000])
})

test('an address that never finishes its reply is given up after twice the time limit, and the queue goes on', async (ctx) => {
  const pc = fakePc(['10.0.0.2'])
  const http: Http = (url, init) => (url.includes('10.0.0.1') ? new Promise(() => {}) : pc.http(url, init))
  const { c } = client(http)
  // The address that answered moved to the front, so the next call does not wait at all.
  const [answers, ms] = await timed(ctx, async () => [await c.call('keys'), await c.call('keys')])
  assert.deepEqual(answers, [{ pcNow: 1 }, { pcNow: 1 }])
  assert.ok(ms >= 8000 && ms <= 8500, `${ms} ms`)
})

// R1: the PC does not count agents.job, so the app may reuse the background check's counter (phone clock set back).
// The op stamped into the reply keeps a recorded agents.job answer from passing as the answer to another op.
const stamped = (op: string) => async (env: Envelope) => {
  const o = await openEnvelope(devKey, env, 0, 'req')
  return o.ok ? sealEnvelope(devKey, 'dev', { ctr: o.body.ctr, op, res: { pcNow: 1 } }, 'res') : null
}

test('a reply stamped for another op is no answer', async () => {
  const { c } = client(fakePc(['10.0.0.1', '10.0.0.2'], stamped('agents.job')).http)
  await assert.rejects(c.call('keys'), /offline/)
})

test('a reply stamped for this op is the answer; an unstamped one (PC 1.0.1) still is', async () => {
  assert.deepEqual(await client(fakePc(['10.0.0.1'], stamped('keys')).http).c.call('keys'), { pcNow: 1 })
  assert.deepEqual(await client(fakePc(['10.0.0.1']).http).c.call('keys'), { pcNow: 1 })
})

// A code for the already paired PC is unchecked (anyone can make one): its addresses count only once they answer sealed (08.12. audit).
test('learn asks only the new addresses; the one that answers sealed goes in front, the old ones all stay', async (ctx) => {
  const pc = fakePc(['10.0.0.9'])
  const { c, stored } = client(pc.http)
  await timed(ctx, () => c.learn(['10.0.0.9', '10.0.0.8']))
  assert.deepEqual(pc.calls, ['http://10.0.0.9:47321/k'])
  assert.deepEqual(stored()!.addrs, ['10.0.0.9', '10.0.0.1', '10.0.0.2'])
})

test('learn keeps addresses that do not answer sealed out of the pairing', async () => {
  const { c, stored } = client(fakePc(['10.0.0.1', 'evil.example'], async () => ({ forged: true })).http)
  await assert.rejects(c.learn(['evil.example']), /offline/)
  assert.deepEqual(stored()!.addrs, ['10.0.0.1', '10.0.0.2'])
})

test('the address list stays at 8 at most, the one that just answered first', async () => {
  const many = { ...paired, addrs: ['10.0.0.1', '10.0.0.2', '10.0.0.3', '10.0.0.4', '10.0.0.5', '10.0.0.6', '10.0.0.7', '10.0.0.8'] }
  const { c, stored } = client(fakePc(['10.0.0.9']).http, many)
  await c.learn(['10.0.0.9'])
  assert.deepEqual(stored()!.addrs, ['10.0.0.9', ...many.addrs.slice(0, 7)])
})

test('watchReach: every answer tells the PC is there, a short call without one that it is gone; a slow forecast says nothing', async () => {
  const seen: boolean[] = []
  let fail = ''
  const call = watchReach(async () => { if (fail) throw new Error(fail) }, (there) => seen.push(there))
  await call('model.ready')
  fail = 'offline'
  await assert.rejects(call('model.ready'), /offline/)
  await assert.rejects(call('forecast', {}, 120_000), /offline/)
  fail = 'no-model' // the PC answered, with a refusal
  await assert.rejects(call('model.ready'), /no-model/)
  assert.deepEqual(seen, [true, false])
})

/** Runs `fn` on made-up time; gives its result and how long it took. */
async function timed<T>(ctx: TestContext, fn: () => Promise<T>): Promise<[T, number]> {
  ctx.mock.timers.enable({ apis: ['setTimeout'] })
  const run = fn()
  const ms = await msUntil(ctx, run)
  ctx.mock.timers.reset()
  return [await run, ms]
}
/** Requests run out in silence, as behind a VPN that is off. */
const silent: Http = (_url, init) => new Promise((_, no) => setTimeout(() => no(netError('timeout', 'SocketTimeoutException')), init.timeoutMs))

test('a PC gone without a word: the long calls waiting give up at once, even behind short ones; the next call asks again', async (ctx) => {
  const ops: number[] = []
  let there = false
  const pc = fakePc(['10.0.0.2'])
  const { c } = client((url, init) => (ops.push(init.timeoutMs!), there ? pc.http(url, init) : silent(url, init)))
  const seen: boolean[] = []
  const call = watchReach(c.call, (t) => seen.push(t))
  const failed = (p: Promise<unknown>) => p.then(() => null, (e) => e as Error)
  // How many of the made-up requests had gone out by the time the long calls gave up: those of the hello, no more.
  let sent = 0
  const [errors] = await timed(ctx, () => {
    const short = ['hello', 'agents.status', 'agents.keys'].map((op) => failed(call(op)))
    const long = Promise.all([call('analysis.list', 1, 15_000), call('analysis.settle', 1, 60_000)].map(failed)).finally(() => (sent = ops.length))
    return Promise.all([long, ...short]).then(([l]) => l as (Error | null)[])
  })
  assert.ok(errors.every((e) => e && noAnswer(e)))
  assert.ok(sent <= 3, String(sent))
  // The short ones were sent, each to both addresses; nothing long was.
  assert.deepEqual(ops, Array(6).fill(4000))
  assert.ok(seen.length > 0 && !seen.includes(true))
  there = true
  assert.deepEqual(await call('agents.status'), { pcNow: 1 })
  assert.equal(seen.at(-1), true)
})

test('a lost poll: "cancel" and a hello waiting behind it still reach the PC, once each, and it counts as reachable again', async (ctx) => {
  const got: unknown[] = []
  const pc = fakePc(['10.0.0.1'], async (env) => {
    const o = await openEnvelope(devKey, env, 0, 'req')
    if (!o.ok) return null
    got.push(o.body.op)
    return sealEnvelope(devKey, 'dev', { ctr: o.body.ctr, op: o.body.op, res: 1 }, 'res')
  })
  for (const cancel of ['analysis.cancel', 'agents.cancel']) {
    got.length = 0
    let lost = 2
    const { c } = client((url, init) => (lost-- > 0 ? silent(url, init) : pc.http(url, init)))
    const seen: boolean[] = []
    const call = watchReach(c.call, (t) => seen.push(t))
    const [answers] = await timed(ctx, () => Promise.all([call('analysis.job', 1).catch((e) => (e as Error).message), call(cancel), call('hello')]))
    assert.deepEqual([answers, got, seen], [['offline', 1, 1], [cancel, 'hello'], [false, true, true]])
  }
})

test('a slow PC that answers the short question is never reported gone, and the calls behind the slow one still go out', async (ctx) => {
  const pc = fakePc(['10.0.0.1'])
  const { c } = client((url, init) => (init.timeoutMs! > 4000 ? silent(url, init) : pc.http(url, init)))
  const seen: boolean[] = []
  const call = watchReach(c.call, (t) => seen.push(t))
  const [[settle, status]] = await timed(ctx, () => Promise.all([call('analysis.settle', 1, 60_000).catch((e) => e as Error), call('agents.status')]))
  assert.ok(noAnswer(settle))
  assert.deepEqual(status, { pcNow: 1 })
  assert.deepEqual(seen, [true])
})

test('the old PC failing late says nothing about the new one, nor stops its calls', async (ctx) => {
  const both = fakePc(['10.0.0.9'], pcWith('pc-2', { res: 'from B' }))
  const { c } = client((url, init) => (url.includes('10.0.0.9') ? both.http(url, init) : silent(url, init)))
  let pcId = 'pc'
  const seen: string[] = []
  const call = watchReach(c.call, (t) => seen.push(`${pcId} ${t}`), () => pcId)
  const [answers] = await timed(ctx, async () => {
    const old = call('agents.status').catch((e) => (e as Error).message)
    await c.pair(codeOf('pc-2', '10.0.0.9'), 'Pixel')
    pcId = 'pc-2'
    return Promise.all([old, call('agents.status'), call('analysis.list', 1, 15_000)])
  })
  assert.deepEqual(answers, ['offline', 'from B', 'from B'])
  assert.deepEqual(seen, ['pc-2 true', 'pc-2 true'])
})

test('a call for one PC never reaches another one paired while it waited in line', async (ctx) => {
  const got: unknown[] = []
  const b = fakePc(['10.0.0.9'], async (env) => {
    const o = await openEnvelope(devKey, env, 0, 'req')
    if (o.ok) got.push(o.body.op)
    return pcWith('pc-2', { res: 'from B' })(env)
  })
  const { c } = client((url, init) => (url.includes('10.0.0.9') ? b.http(url, init) : silent(url, init)))
  const call = watchReach(c.call, () => {})
  const [answers] = await timed(ctx, async () => {
    // Holds the line until B is paired.
    const slow = call('hello').catch(() => {})
    const forA = [call('analysis.start', 1, 15_000, 'pc'), call('analysis.job', 7, undefined, 'pc'), call('analysis.cancel', undefined, undefined, 'pc')].map((p) => p.catch((e) => (e as Error).message))
    await c.pair(codeOf('pc-2', '10.0.0.9'), 'Pixel')
    await slow
    return Promise.all([...forA, call('agents.status', undefined, undefined, 'pc-2')])
  })
  assert.equal(answers.at(-1), 'from B')
  assert.ok(answers.slice(0, 3).every((m) => noAnswer(new Error(String(m)))), String(answers))
  assert.deepEqual(got, ['agents.status'])
})

test('a long call asks once more right before it is sent, after the wait in line and its hello; refused, it never goes out', async (ctx) => {
  const got: unknown[] = []
  const pc = fakePc(['10.0.0.1'], async (env) => {
    const o = await openEnvelope(devKey, env, 0, 'req')
    if (!o.ok) return null
    got.push(o.body.op)
    return sealEnvelope(devKey, 'dev', { ctr: o.body.ctr, op: o.body.op, res: 1 }, 'res')
  })
  const { c } = client(pc.http)
  const call = watchReach(c.call, () => {})
  let seen: unknown[] = []
  const stop = () => {
    seen = [...got]
    throw new Error('stop')
  }
  await timed(ctx, () => Promise.all([call('agents.status'), assert.rejects(call('analysis.start', 1, 15_000, 'pc', stop), /^Error: stop$/), call('agents.keys')]))
  assert.deepEqual([seen, got], [['agents.status', 'hello'], ['agents.status', 'hello', 'agents.keys']])
})

test('without an answer the error says per address what happened, with Android\'s own words', async () => {
  const fails: Record<string, () => Promise<unknown>> = {
    '10.0.0.1': async () => { throw netError('failed to connect to /10.0.0.1 (port 47321) after 4000ms', 'SocketTimeoutException') },
    '10.0.0.2': async () => { throw netError('Failed to connect to /10.0.0.2:47321', 'ConnectException') },
    // The PC closes the connection without a word when the code is wrong or used up.
    '10.0.0.3': async () => { throw netError('unexpected end of stream on com.android.okhttp.Address@1', 'IOException') },
    '10.0.0.4': async () => ({ hello: 'router' })
  }
  const http: Http = async (url) => {
    const out = await fails[new URL(url).hostname]()
    return { status: 200, ok: true, json: async () => out, text: async () => '', setCookies: [] }
  }
  const { c } = client(http, { ...paired, addrs: Object.keys(fails) })
  const e = await c.call('hello').then(() => null, (x) => x)
  assert.ok(e instanceof Offline)
  assert.equal(e.message, 'offline')
  assert.deepEqual(e.misses.map((m) => [m.addr, m.why]), [['10.0.0.1', 'silent'], ['10.0.0.2', 'unreachable'], ['10.0.0.3', 'code'], ['10.0.0.4', 'code']])
  assert.match(e.misses[1].raw, /^ConnectException: Failed to connect/)
})

const pairKey = new Uint8Array(32).fill(9)
const codeOf = (pc: string, addr: string): PairingCode => ({ v: 1, pc, name: 'Laptop', addrs: [addr], port: 47321, key: toB64url(pairKey), exp: 0 })
/** A PC that takes the pairing code; sealed with the old device key it answers `old`. */
const pcWith = (pcId: string, old: Record<string, unknown>) => async (env: Envelope) => {
  if (env.d === 'pair') {
    const o = await openEnvelope(pairKey, env, 0, 'req')
    return o.ok && sealEnvelope(pairKey, 'pair', { ctr: o.body.ctr, deviceId: 'dev-new', deviceKey: toB64url(devKey), pcId, pcName: 'Laptop', keys: { finnhub: 'fh' } }, 'res')
  }
  const o = await openEnvelope(devKey, env, 0, 'req')
  return o.ok && sealEnvelope(devKey, 'dev', { ctr: o.body.ctr, ...old }, 'res')
}
const ask = (yes: boolean) => {
  const asked: string[][] = []
  return { asked, o: { other: async (a: string, b: string) => (asked.push([a, b]), yes), first: async () => yes } }
}

test('scan: the code of the paired PC only brings its new address, the pairing stays', async () => {
  const pc = fakePc(['10.0.0.9'], pcWith('pc', { res: { pcNow: 1 } }))
  const { c, stored } = client(pc.http)
  const a = ask(false)
  assert.equal(await c.scan(codeOf('pc', '10.0.0.9'), 'Pixel', a.o), 'learned')
  assert.equal(stored()!.deviceId, 'dev')
  assert.equal(stored()!.addrs[0], '10.0.0.9')
  assert.deepEqual([a.asked, c.gen()], [[], 0])
})

test('scan: the paired PC not answering is an error with its addresses, not a silent success', async () => {
  const { c, stored } = client(fakePc([]).http)
  await assert.rejects(c.scan(codeOf('pc', '10.0.0.9'), 'Pixel', ask(true).o), (e) => e instanceof Offline && e.misses[0].addr === '10.0.0.9')
  assert.equal(stored()!.deviceId, 'dev')
})

test('scan: a PC that removed this phone pairs it anew with the same code', async () => {
  const pc = fakePc(['10.0.0.9'], pcWith('pc', { error: 'removed' }))
  const { c, stored, removed } = client(pc.http)
  assert.deepEqual(await c.scan(codeOf('pc', '10.0.0.9'), 'Pixel', ask(false).o), { keys: { finnhub: 'fh' } })
  assert.equal(removed(), 1)
  assert.equal(stored()!.deviceId, 'dev-new')
})

test('scan: another PC only after a yes; a no asks nobody and changes nothing', async () => {
  const pc = fakePc(['10.0.0.9'], pcWith('pc2', {}))
  const { c, stored } = client(pc.http)
  const no = ask(false)
  assert.equal(await c.scan(codeOf('pc2', '10.0.0.9'), 'Pixel', no.o), 'cancelled')
  assert.deepEqual([no.asked, c.gen(), pc.calls.length], [[['Laptop', 'Desktop']], 0, 0])
  assert.deepEqual(stored(), paired)
  const yes = ask(true)
  await c.scan(codeOf('pc2', '10.0.0.9'), 'Pixel', yes.o)
  assert.ok(c.gen() > 0)
  assert.equal(stored()!.pcId, 'pc2')
})

/** Storage as on the phone: one job after another, each answer a little later. */
function slowStore(first: Pairing | null) {
  let v = first
  let q: Promise<unknown> = Promise.resolve()
  const job = <T>(fn: () => T): Promise<T> => {
    const r = q.then(async () => {
      const x = fn()
      await new Promise((ok) => setTimeout(ok, 5))
      return x
    })
    q = r
    return r
  }
  return { now: () => v, load: () => job(() => v), save: (p: Pairing) => job(() => void (v = p)), remove: () => job(() => void (v = null)) }
}

test('unpairing while a call reads or writes its counter stays unpaired', async () => {
  // The second address answers (asked 300 ms after the first), so the call also saves the new order.
  await Promise.all([...Array(15), ...Array(30)].map(async (_, i) => {
    const ms = i < 15 ? 2 * i : 260 + 2 * i
    const s = slowStore(paired)
    const c = createLinkClient({ http: fakePc(['10.0.0.2']).http, load: s.load, save: s.save, onRemoved: async () => {} })
    const hello = c.call('hello').catch(() => {})
    await new Promise((ok) => setTimeout(ok, ms))
    c.changed()
    await s.remove()
    await hello
    assert.equal(await s.load(), null, `${ms} ms`)
  }))
})

test('a late "removed" of the old PC does not take the new pairing away', async () => {
  const s = slowStore(paired)
  const old = pcWith('pc', { error: 'removed' })
  const neu = pcWith('pc2', {})
  const http: Http = async (url, init) => {
    if (url.includes('10.0.0.1')) await new Promise((ok) => setTimeout(ok, 80))
    const out = await (url.includes('10.0.0.1') ? old : neu)(JSON.parse(init.body!))
    return { status: 200, ok: true, json: async () => out, text: async () => '', setCookies: [] }
  }
  const c = createLinkClient({ http, load: s.load, save: s.save, onRemoved: () => s.remove() })
  const hello = c.call('hello').catch((e) => (e as Error).message)
  await new Promise((ok) => setTimeout(ok, 20))
  await c.scan(codeOf('pc2', '10.0.0.9'), 'Pixel', ask(true).o)
  assert.equal(await hello, 'removed')
  assert.equal((await s.load())?.pcId, 'pc2')
})

test('an answer that is no JSON (empty, a web page) is something that answered, not "no connection"', async () => {
  const http: Http = async () => ({ status: 200, ok: true, json: async () => JSON.parse('<html>'), text: async () => '<html>', setCookies: [] })
  const e = await client(http).c.call('hello').then(() => null, (x) => x)
  assert.deepEqual((e as Offline).misses.map((m) => m.why), ['code', 'code'])
})

test('scan: the first PC only after a yes that names it and its addresses; a no sends nothing', async () => {
  const pc = fakePc(['10.0.0.9'], pcWith('pc2', {}))
  const { c, stored } = client(pc.http, null)
  const seen: unknown[] = []
  const o = (yes: boolean) => ({ ...ask(false).o, first: async (name: string, addrs: string[]) => (seen.push([name, addrs]), yes) })
  assert.equal(await c.scan(codeOf('pc2', '10.0.0.9'), 'Pixel', o(false)), 'cancelled')
  assert.deepEqual([seen, c.gen(), pc.calls.length, stored()], [[['Laptop', ['10.0.0.9']]], 0, 0, null])
  await c.scan(codeOf('pc2', '10.0.0.9'), 'Pixel', o(true))
  assert.equal(stored()!.pcId, 'pc2')
})

test('requests to the PC follow no redirect and take no endless answer', async () => {
  const seen: HttpInit[] = []
  const pc = fakePc(['10.0.0.1'])
  const { c } = client((url, init) => (seen.push(init), pc.http(url, init)))
  await c.call('hello')
  await c.call('sync')
  // A hello asks all addresses at once.
  assert.deepEqual(seen.map((i) => [i.redirect, i.maxBytes]), [['manual', 1024 * 1024], ['manual', 16 * 1024 * 1024]])
})
