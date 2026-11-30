/**
 * Live quality tiers (CLAUDE.md 8.4, P4 principle): a GPU benchmark at launch picks the highest of
 * four tiers that holds 60 fps; Live drops one tier after 2 s above the 16.7 ms frame budget.
 */
export const TIERS = ['ultra', 'high', 'medium', 'low'] as const;
export type Tier = (typeof TIERS)[number];
export const FRAME_BUDGET_MS = 1000 / 60;
export const DROP_AFTER_MS = 2000;

export interface TierBenchmark {
  readonly tier: Tier;
  /** 99th-percentile frame time in milliseconds measured for this tier. */
  readonly p99Ms: number;
}

/** Highest tier whose p99 frame time fits the budget; 'low' when nothing fits. */
export function pickTier(results: readonly TierBenchmark[]): Tier {
  for (const tier of TIERS) {
    const r = results.find((b) => b.tier === tier);
    if (r && r.p99Ms <= FRAME_BUDGET_MS) return tier;
  }
  return 'low';
}

export function lowerTier(tier: Tier): Tier {
  const i = TIERS.indexOf(tier);
  return TIERS[Math.min(i + 1, TIERS.length - 1)] ?? 'low';
}

/**
 * Tracks frame times and says when to drop a tier: every frame over budget for 2 s in a row.
 * Never stutter to keep quality (R16) - drop the tier instead.
 */
export class TierGovernor {
  private overSinceMs: number | null = null;
  constructor(private tier: Tier) {}

  get current(): Tier {
    return this.tier;
  }

  /** Feed one frame; `nowMs` is a monotonic clock. Returns true when the tier was lowered. */
  frame(frameTimeMs: number, nowMs: number): boolean {
    if (frameTimeMs <= FRAME_BUDGET_MS) {
      this.overSinceMs = null;
      return false;
    }
    this.overSinceMs ??= nowMs;
    if (nowMs - this.overSinceMs >= DROP_AFTER_MS && this.tier !== 'low') {
      this.tier = lowerTier(this.tier);
      this.overSinceMs = null;
      return true;
    }
    return false;
  }
}

/** What each tier changes (P4: Live keeps 60 fps by dropping tiers; Studio always renders Ultra). */
export interface TierSettings {
  /** Scene render resolution relative to the output. */
  renderScale: number;
  /** DRIFT particle count. */
  particles: number;
  /** Bloom mip levels. */
  bloomLevels: number;
  /** Temporal anti-aliasing (jitter + history). */
  taa: boolean;
}

export const TIER_SETTINGS: Readonly<Record<Tier, TierSettings>> = {
  ultra: { renderScale: 1, particles: 1 << 20, bloomLevels: 6, taa: true },
  high: { renderScale: 1, particles: 1 << 19, bloomLevels: 5, taa: true },
  medium: { renderScale: 0.85, particles: 1 << 18, bloomLevels: 5, taa: true },
  low: { renderScale: 0.67, particles: 1 << 17, bloomLevels: 4, taa: false },
};
