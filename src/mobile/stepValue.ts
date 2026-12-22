const MAX = 500

/** An indicator setting one step up or down, within its limits (the smallest value is one step). */
export const stepValue = (value: number, dir: 1 | -1, step: number): number =>
  // Rounded: 0.2 + 0.1 is 0.30000000000000004.
  Math.min(MAX, Math.max(step, Number((value + dir * step).toFixed(6))))
