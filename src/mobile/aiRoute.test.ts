import test from 'node:test'
import assert from 'node:assert/strict'
import { cancelsPc, chooseRoute, keptRoute, runPath, useAiRoute } from './aiRoute.ts'

const yes = async () => true
const no = async () => false

test('chooseRoute: a PC that offers wins; else the own way only in a debug build', async () => {
  assert.equal(await chooseRoute(true, yes, yes), 'pc')
  assert.equal(await chooseRoute(true, no, yes), 'own')
  assert.equal(await chooseRoute(true, no, no), 'none')
  assert.equal(await chooseRoute(false, no, no), 'none')
  assert.equal(await chooseRoute(false, yes, yes), 'own')
})

test('chooseRoute: an offline PC is not asked; a throwing offer counts as no offer, a throwing gate as release', async () => {
  let asked = 0
  assert.equal(await chooseRoute(false, async () => (asked++, true), no), 'none')
  assert.equal(asked, 0)
  assert.equal(await chooseRoute(true, async () => { throw new Error('unknown-op') }, yes), 'own')
  assert.equal(await chooseRoute(true, (async () => 'yes') as never, no), 'none')
  assert.equal(await chooseRoute(true, no, async () => { throw new Error('no plugin') }), 'none')
})

test('runPath keeps the shown way: pc never turns into own', () => {
  assert.equal(runPath('pc', false), 'pc')
  const off = runPath('pc', true)
  assert.ok(off instanceof Error)
  assert.match(off.message, /PC nicht erreichbar|PC not reachable/)
  assert.equal(runPath('own', false), 'own')
  assert.equal(runPath('own', true), 'own')
  assert.ok(runPath('none', false) instanceof Error)
  assert.ok(runPath('none', true) instanceof Error)
  const old = runPath('none', false, true)
  assert.ok(old instanceof Error)
  assert.match(old.message, /aktualisieren|update/i)
  assert.match((runPath('none', true, true) as Error).message, /PC nicht erreichbar|PC not reachable/)
})

test('the route store starts at none', () => {
  assert.deepEqual(useAiRoute.getState(), { route: 'none', pcOld: false })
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
