// Hard budget/call-count guard for Gemini API calls.
// Prevents cost abuse. Must be checked before every real API call.

export interface BudgetLimits {
  maxCalls: number;
  maxCostUsd: number;
}

export class CallBudgetGuard {
  private limits: BudgetLimits;
  callsMade = 0;
  spentUsd = 0;
  private exhausted = false;

  constructor(limits: BudgetLimits) {
    this.limits = limits;
  }

  /**
   * Attempt to consume budget for one call.
   * Returns true if allowed (and deducts), false if over limit.
   * Once exhausted, always returns false.
   */
  tryConsume(estimatedCostUsd: number): boolean {
    if (this.exhausted) return false;

    if (this.callsMade >= this.limits.maxCalls) {
      this.exhausted = true;
      return false;
    }

    if (this.spentUsd + estimatedCostUsd > this.limits.maxCostUsd) {
      this.exhausted = true;
      return false;
    }

    this.callsMade++;
    this.spentUsd += estimatedCostUsd;
    return true;
  }

  get remaining(): { calls: number; usd: number } {
    return {
      calls: Math.max(0, this.limits.maxCalls - this.callsMade),
      usd: Math.max(0, this.limits.maxCostUsd - this.spentUsd),
    };
  }

  get isExhausted(): boolean {
    return this.exhausted;
  }
}

// Singleton for the smoke-test phase: hard cap of 1 call, $0.10
let _smokeGuard: CallBudgetGuard | null = null;

export function getSmokeGuard(): CallBudgetGuard {
  if (!_smokeGuard) {
    _smokeGuard = new CallBudgetGuard({ maxCalls: 1, maxCostUsd: 0.10 });
  }
  return _smokeGuard;
}

export function resetSmokeGuard(): void {
  _smokeGuard = null;
}
