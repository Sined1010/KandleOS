import { test } from 'node:test'
import assert from 'node:assert/strict'
import { correlate } from './correlation.ts'

test('returns of mirrored series correlate at -1', () => {
  const up = [100, 102, 101, 104, 103, 106]
  const down = up.map((v) => 200 - v)
  const r = correlate([{ label: 'A', values: up }, { label: 'B', values: down }], 'returns')
  assert.ok(!('error' in r))
  assert.ok((r.matrix[0][1] as number) < -0.99)
})
