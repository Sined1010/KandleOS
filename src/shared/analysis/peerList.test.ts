import { test } from 'node:test'
import assert from 'node:assert/strict'
import { setLang } from '../i18n.ts'
import { addPeer, checkPreview, listBlocked, peersFor, removePeer, type PeerList } from './peerList.ts'

setLang('de')
const auto = ['MSFT', 'IBM', 'DELL', 'HPQ']
const fresh = (over: Partial<PeerList> = {}): PeerList => ({ symbol: 'AAPL', auto, list: [...auto], ...over })
const added = (l: PeerList, s: string): PeerList => {
  const r = addPeer(l, s)
  assert.ok(!('error' in r), JSON.stringify(r))
  return r
}

test('an unchanged list is the automatic one; remove and add of the same firm is unchanged again', () => {
  assert.equal(peersFor(fresh(), 'AAPL'), undefined)
  assert.equal(peersFor(null, 'AAPL'), undefined)
  const back = added(removePeer(fresh(), 'IBM'), 'ibm')
  assert.equal(peersFor(back, 'AAPL'), undefined)
  assert.deepEqual(peersFor(removePeer(fresh(), 'IBM'), 'AAPL'), ['MSFT', 'DELL', 'HPQ'])
})

test('after a gap the automatic list is empty: three added firms are a list by hand', () => {
  const l = added(added(added({ symbol: 'AAPL', auto: [], list: [] }, ' goog '), 'MSFT'), 'IBM')
  assert.deepEqual(l.list, ['GOOG', 'MSFT', 'IBM'])
  assert.deepEqual(peersFor(l, 'AAPL'), ['GOOG', 'MSFT', 'IBM'])
  assert.equal(listBlocked(l, 'AAPL'), false)
})

test('addPeer refuses duplicates, the firm itself, crypto, nonsense and an eleventh', () => {
  for (const bad of ['MSFT', 'aapl', 'BTCUSDT', '', 'a b', 'ZZZZ!']) assert.ok('error' in addPeer(fresh(), bad), bad)
  const ten = ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H', 'I', 'J'].map((s) => s + 'A')
  assert.ok('error' in addPeer(fresh({ list: ten }), 'MSFT'))
})

test('a changed list under three is blocked, an unchanged short one is not', () => {
  const two = removePeer(removePeer(fresh(), 'IBM'), 'DELL')
  assert.equal(listBlocked(two, 'AAPL'), true)
  assert.equal(listBlocked(fresh({ auto: ['MSFT'], list: ['MSFT'] }), 'AAPL'), false)
})

test('checkPreview refuses a malformed answer and a symbol twice', () => {
  const p = (symbol: string) => ({ symbol, name: 'X', ratio: 1 })
  assert.deepEqual(checkPreview({ level: 4, peers: [p('MSFT'), p('IBM')] }), { level: 4, peers: [p('MSFT'), p('IBM')] })
  for (const bad of [{ level: 4, peers: [p('MSFT'), p('MSFT')] }, { level: 5, peers: [] }, { level: 3, peers: [{ symbol: 'IBM' }] }, null, 'x'])
    assert.ok('reason' in checkPreview(bad), JSON.stringify(bad))
})

test('a list of another symbol is never sent', () => {
  const l = removePeer(fresh(), 'IBM')
  assert.equal(peersFor(l, 'MSFT'), undefined)
  assert.equal(listBlocked(removePeer(removePeer(fresh(), 'IBM'), 'DELL'), 'MSFT'), false)
})
