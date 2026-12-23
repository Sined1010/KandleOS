let memo: Promise<boolean> | null = null

/** The phone may analyse on its own only in the debug APK; an error or an odd answer means no. Asked once. */
export function ownAllowed(info: () => Promise<{ debug: boolean }>): Promise<boolean> {
  memo ??= info().then((r) => r?.debug === true, () => false)
  return memo
}

let running = false
/** An own run is under way: no second one until it ends. */
export const ownRunning = (): boolean => running
export function setOwnRunning(on: boolean): void {
  running = on
}

/** For tests only. */
export function resetOwnGate(): void {
  memo = null
  running = false
}
