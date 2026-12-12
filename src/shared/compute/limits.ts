// Aus TradingAgents (https://github.com/TauricResearch/TradingAgents), Tag v1.0.2, Commit 647ae8b, src/contracts/limits.ts (nur PORTFOLIO) – Apache-2.0.
// Geändert von KandleOS: nur die Konstante PORTFOLIO übernommen.
// Copyright 2026 Tauric Research
// SPDX-License-Identifier: Apache-2.0
/** Portfolio tools: the most holdings one call takes, and how far weights may sum from 1 before a note says so. */
export const PORTFOLIO = {
  holdings: 20,
  weightSumTolerance: 1e-9,
  /** A portfolio variance at or below this fraction of its holdings' own (weighted) variances is 0. */
  varianceTolerance: 1e-12,
  /** Efficient-frontier points one optimization gives at most. */
  frontierPoints: 10,
} as const;
