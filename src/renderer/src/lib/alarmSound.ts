// PC: when the alarm sound rings (services/alarmWatch.ts plays it). No sound file here, so node can test it.

/** Alarms this soon after a sound stay silent: the catch-up at start reports several hits within seconds. */
const QUIET_MS = 5000

export function createAlarmSound(play: () => void, now: () => number): () => void {
  let last = -Infinity
  return () => {
    if (now() - last < QUIET_MS) return
    last = now()
    play()
  }
}
