import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createAlarmSound } from './alarmSound.ts'

test('alarms close together ring once, the next one after five quiet seconds rings again', () => {
  let now = 0
  const rang: number[] = []
  const ring = createAlarmSound(() => rang.push(now), () => now)
  for (now of [0, 0, 3000, 4999, 5000, 9999, 10_000]) ring()
  // Counted from the last sound, not the last alarm: a steady run of alarms cannot keep it silent.
  assert.deepEqual(rang, [0, 5000, 10_000])
})
