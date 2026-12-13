let memo: Promise<boolean> | null = null

/** The phone may analyse on its own only in the debug APK; an error or an odd answer means no. Asked once. */
export function ownAllowed(info: () => Promise<{ debug: boolean }>): Promise<boolean> {
  memo ??= info().then((r) => r?.debug === true, () => false)
  return memo
}

/** After a good hello the debug phone hands its own runs to the PC; never rejects, so it cannot fail the hello. */
export const afterHello = (allowed: () => Promise<boolean>, run: () => Promise<unknown>): Promise<void> =>
  allowed()
    .then(async (ok) => void (ok && (await run())))
    .catch(() => {})

let running = false
/** An own run is under way: its book line may be in the outbox before its run, so no transfer until it ends. */
export const ownRunning = (): boolean => running
export function setOwnRunning(on: boolean): void {
  running = on
}

/** For tests only. */
export function resetOwnGate(): void {
  memo = null
  running = false
}
