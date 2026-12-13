import test from 'node:test'
import assert from 'node:assert/strict'
import { bookOn, phoneLines, type BookIo } from './bookStore.ts'
import type { BookEntry } from './book.ts'

function entry(k: number, over: Partial<BookEntry> = {}): BookEntry {
  return {
    id: `2026-11-0${k}_${k}`, book: 'test', symbol: 'AAPL', asOf: 1000 + k, decidedAt: 2000 + k, baseTime: 1000 + k,
    timeZone: 'America/New_York', rating: 'Buy', draft: null, horizon: 'MEDIUM', reason: 'because', provider: 'anthropic',
    model: 'm', source: 'yahoo', bench: null, benchSource: null,
    basis: { methods: ['technical'], parts: ['a'], version: 1 }, appVersion: '0.4.0', ...over
  }
}
const memory = (text = '') => {
  const appended: string[] = []
  const io: BookIo = { read: async () => text, append: async (t) => void appended.push(t) }
  return { io, appended }
}

test('bookOn reads the text of the io and appends one line per add', async () => {
  const { io, appended } = memory(JSON.stringify({ entry: entry(1) }) + '\n')
  const b = bookOn(io)
  assert.deepEqual((await b.read()).entries.map((e) => e.id), [entry(1).id])
  assert.equal(await b.add(entry(2)), true)
  assert.equal(appended.length, 1)
  assert.equal(appended[0], JSON.stringify({ entry: entry(2) }) + '\n')
})

test('bookOn starts on a fresh line after a torn last line', async () => {
  const { io, appended } = memory(JSON.stringify({ entry: entry(1) }))
  await bookOn(io).add(entry(2))
  assert.equal(appended[0][0], '\n')
})

test('phoneLines keeps only own-kind entries and manual give-ups', () => {
  const keep = JSON.stringify({ entry: entry(1) })
  const manual = JSON.stringify({ dropped: entry(1).id, h: 5, manual: true })
  const text = [
    keep,
    JSON.stringify({ settled: entry(1).id, s: { id: entry(1).id, h: 5, entryTime: 1, entry: 100, exitTime: 2, exit: 101, ret: 1, benchRet: null, excess: null } }),
    JSON.stringify({ lesson: entry(1).id, text: 'x', model: 'm', writtenAt: 1 }),
    JSON.stringify({ dropped: entry(1).id, h: 20 }),
    JSON.stringify({ entry: entry(2, { book: 'live' }) }),
    JSON.stringify({ entry: entry(3, { reason: 'x'.repeat(5000) }) }),
    JSON.stringify({ dropped: entry(1).id, h: 5, manual: true, pad: 'x'.repeat(5000) }),
    'nonsense',
    manual
  ].join('\n')
  assert.equal(phoneLines(text, 'test'), keep + '\n' + manual + '\n')
  assert.equal(phoneLines('', 'test'), '')
})

test('phoneLines keeps at most 2000 lines', () => {
  const lines = Array.from({ length: 2500 }, (_, i) => JSON.stringify({ dropped: `id${i}`, h: 5, manual: true }))
  assert.equal(phoneLines(lines.join('\n'), 'live').split('\n').length, 2001)
})
