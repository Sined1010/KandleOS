// Aus TradingAgents (https://github.com/TauricResearch/TradingAgents), Tag v1.0.2, Commit 647ae8b, src/compute/valuation.ts – Apache-2.0.
// Geändert von KandleOS: nur Abzinsungs-Kern, linear auslaufendes Wachstum.
// Copyright 2026 Tauric Research
// SPDX-License-Identifier: Apache-2.0
/**
 * Discounting of a stream of cash flows: flows are discounted at the end of each year from the valuation date, and the
 * terminal value is a perpetuity growing at the terminal rate. Rates are in percent a year (9 is 9%). Only the present
 * value is kept; no value per share and no distance to a market cap comes out of this file.
 */

/** Growth after the fade, and the years it takes to get there. */
export const TERMINAL_PCT = 2.5
export const FADE_YEARS = 10
/** The search range of the growth the price implies. */
export const GROWTH_MIN = -30
export const GROWTH_MAX = 150

/** Why a discount and terminal growth rate pair cannot be used, or nothing when it can. */
function rates(discount: number, growth: number): string | undefined {
  if (discount < 1) return `a discount rate of ${discount}% is below 1%: rates are in percent (9 is 9%)`
  if (growth >= discount) return `the terminal growth rate (${growth}%) must be below the discount rate (${discount}%)`
  return undefined
}

function value(flows: number[], discount: number, growth: number): number {
  const r = discount / 100
  const g = growth / 100
  const presentFlows = flows.reduce((sum, flow, i) => sum + flow / (1 + r) ** (i + 1), 0)
  const last = flows.at(-1) as number
  const terminal = (last * (1 + g)) / (r - g)
  // The terminal value is reached at the end of the last year.
  return presentFlows + terminal / (1 + r) ** flows.length
}

/** Flow of each year ahead: grows by g1 in year 1, the rate falls linearly to the terminal rate in year 10. */
function fading(base: number, g1Pct: number): number[] {
  const out: number[] = []
  let flow = base
  for (let year = 0; year < FADE_YEARS; year++) {
    flow *= 1 + (g1Pct + ((TERMINAL_PCT - g1Pct) * year) / (FADE_YEARS - 1)) / 100
    out.push(flow)
  }
  return out
}

/** Present value of `base` growing at g1 in year 1 and fading to 2.5 %, plus the terminal value; NaN for an unusable rate. */
export function presentValue(base: number, g1Pct: number, ratePct: number): number {
  if (!(base > 0) || rates(ratePct, TERMINAL_PCT)) return NaN
  return value(fading(base, g1Pct), ratePct, TERMINAL_PCT)
}

/** The first-year growth (percent) at which the present value equals `cap`; the search bound when it lies outside, NaN for an unusable rate. */
export function impliedGrowth(base: number, ratePct: number, cap: number): number | { above: 150 } | { below: -30 } {
  // A rate at or below the terminal growth has no present value; NaN, not a bound.
  if (!Number.isFinite(presentValue(base, 0, ratePct))) return NaN
  if (cap > presentValue(base, GROWTH_MAX, ratePct)) return { above: 150 }
  if (cap < presentValue(base, GROWTH_MIN, ratePct)) return { below: -30 }
  let lo = GROWTH_MIN
  let hi = GROWTH_MAX
  for (let i = 0; i < 80; i++) {
    const mid = (lo + hi) / 2
    if (presentValue(base, mid, ratePct) < cap) lo = mid
    else hi = mid
  }
  return (lo + hi) / 2
}
