import test from 'node:test'
import assert from 'node:assert/strict'
import { cancelsPc, chooseRoute, keptRoute, runPath, runsHere, useAiRoute, whyOwn } from './aiRoute.ts'

const yes = async () => true
const no = async () => false

test('chooseRoute: a PC that offers wins, else this phone; an offline PC is not asked', async () => {
  assert.equal(await chooseRoute(true, yes), 'pc')
  assert.equal(await chooseRoute(true, no), 'own')
  assert.equal(await chooseRoute(true, async () => { throw new Error('unknown-op') }), 'own')
  assert.equal(await chooseRoute(true, (async () => 'yes') as never), 'own')
  let asked = 0
  assert.equal(await chooseRoute(false, async () => (asked++, true)), 'own')
  assert.equal(asked, 0)
})

test('runPath keeps the shown way: pc never turns into own', () => {
  assert.equal(runPath('pc', false, false, 'pc'), 'pc')
  const off = runPath('pc', true, false, 'pc')
  assert.ok(off instanceof Error)
  assert.match(off.message, /PC nicht erreichbar|PC not reachable/)
  assert.equal(runPath('own', false, false, 'own'), 'own')
  assert.equal(runPath('own', true, false, 'own'), 'own')
  assert.ok(runPath('none', false, false, 'none') instanceof Error)
  assert.ok(runPath('none', true, false, 'none') instanceof Error)
  const old = runPath('none', false, true, 'none')
  assert.ok(old instanceof Error)
  assert.match(old.message, /aktualisieren|update/i)
  assert.match((runPath('none', true, true, 'none') as Error).message, /PC nicht erreichbar|PC not reachable/)
})

test('runPath refuses when the way shown is no longer the way', () => {
  for (const [route, shown] of [['own', 'pc'], ['pc', 'own'], ['own', 'none'], ['pc', 'none']] as const) {
    const r = runPath(route, false, false, shown)
    assert.ok(r instanceof Error, `${shown} → ${route}`)
    assert.match(r.message, /woanders rechnen|run somewhere else/)
  }
  // Nowhere to run now: the reason is the PC, nothing would run elsewhere.
  assert.match((runPath('none', true, false, 'pc') as Error).message, /PC nicht erreichbar|PC not reachable/)
  assert.match((runPath('none', false, true, 'pc') as Error).message, /aktualisieren|update/i)
})

test('the route store starts at none', () => {
  assert.deepEqual(useAiRoute.getState(), { route: 'none', pcOld: false, pcFailed: false, ownRuns: false, savedRuns: false })
})

test('runs from a backup can be opened, but are no own runs: the note on provider and cost stays', () => {
  assert.deepEqual(runsHere([]), { ownRuns: false, savedRuns: false })
  assert.deepEqual(runsHere([{ origin: 'backup' }]), { ownRuns: false, savedRuns: true })
  assert.deepEqual(runsHere([{ origin: 'backup' }, { origin: 'own' }]), { ownRuns: true, savedRuns: true })
})

test('whyOwn: the reason a paired phone runs it itself, none for a phone without a PC', () => {
  const said = { pcOld: false, pcFailed: false }
  assert.equal(whyOwn('offline', said), 'off')
  assert.equal(whyOwn('online', { ...said, pcOld: true }), 'old')
  assert.equal(whyOwn('online', { ...said, pcFailed: true }), 'failed')
  // Back online and not asked again yet: nothing is claimed about the PC.
  assert.equal(whyOwn('online', said), null)
  // Off now, or unpaired: an older answer no longer counts.
  assert.equal(whyOwn('offline', { ...said, pcFailed: true }), 'off')
  assert.equal(whyOwn('none', { pcOld: true, pcFailed: true }), null)
})

test('a run in flight keeps its way: the route stays, and cancel goes where the run goes', () => {
  assert.equal(keptRoute('own', 'pc', null), 'pc')
  assert.equal(keptRoute('pc', 'own', 'pc'), 'pc')
  assert.equal(keptRoute('own', 'none', 'own'), 'own')
  assert.equal(cancelsPc('pc', 'own'), true)
  assert.equal(cancelsPc('own', 'pc'), false)
  assert.equal(cancelsPc(null, 'pc'), true)
  assert.equal(cancelsPc(null, 'own'), false)
})
