import type { IntervalPresetId, ScheduleConfig } from './types';

export interface IntervalPreset {
  id: Exclude<IntervalPresetId, 'custom'>;
  name: string;
  badge: string;
  description: string;
  mainIntervalSec: number;
  randomEnabled: boolean;
  jitterPercent: number;
  recommendedDailyLimit: number;
}

export const INTERVAL_PRESETS: IntervalPreset[] = [
  {
    id: 'safe',
    name: 'Safe / Human-like',
    badge: 'Recommended',
    description: 'Best for Outlook personal & cold outreach. ~40 emails/hr with natural random spacing.',
    mainIntervalSec: 90,
    randomEnabled: true,
    jitterPercent: 30,
    recommendedDailyLimit: 200,
  },
  {
    id: 'balanced',
    name: 'Balanced',
    badge: 'Moderate',
    description: 'Good for warm lists and Microsoft 365 accounts. ~80 emails/hr with jitter.',
    mainIntervalSec: 45,
    randomEnabled: true,
    jitterPercent: 30,
    recommendedDailyLimit: 300,
  },
  {
    id: 'fast',
    name: 'Fast',
    badge: 'M365 / Internal',
    description: 'Quick fixed interval for trusted internal lists or small batches.',
    mainIntervalSec: 15,
    randomEnabled: false,
    jitterPercent: 20,
    recommendedDailyLimit: 500,
  },
];

export const MIN_INTERVAL_SEC = 5;
export const MAX_INTERVAL_SEC = 86400; // 24 hours

export function clampIntervalSec(sec: number): number {
  if (!Number.isFinite(sec)) return 60;
  return Math.max(MIN_INTERVAL_SEC, Math.min(MAX_INTERVAL_SEC, Math.round(sec)));
}

export function getIntervalBoundsSec(
  config: Pick<ScheduleConfig, 'mainIntervalSec' | 'randomEnabled' | 'jitterPercent'>,
): { minSec: number; maxSec: number } {
  const base = clampIntervalSec(config.mainIntervalSec);
  if (!config.randomEnabled) {
    return { minSec: base, maxSec: base };
  }
  const pct = Math.max(5, Math.min(80, Number.isFinite(config.jitterPercent) ? config.jitterPercent : 30));
  const delta = Math.max(1, Math.round((base * pct) / 100));
  const minSec = Math.max(MIN_INTERVAL_SEC, base - delta);
  const maxSec = Math.min(MAX_INTERVAL_SEC, base + delta);
  return { minSec, maxSec };
}

/**
 * Computes the next wait delay in milliseconds.
 * When randomEnabled is false, returns mainIntervalSec * 1000 exactly.
 * When randomEnabled is true, picks uniformly within [minSec, maxSec].
 */
export function computeNextDelayMs(
  config: Pick<ScheduleConfig, 'mainIntervalSec' | 'randomEnabled' | 'jitterPercent'>,
  rng: () => number = Math.random,
): number {
  const { minSec, maxSec } = getIntervalBoundsSec(config);
  if (minSec === maxSec) {
    return minSec * 1000;
  }
  const r = Math.max(0, Math.min(0.999999, rng()));
  const chosenSec = minSec + Math.floor(r * (maxSec - minSec + 1));
  return chosenSec * 1000;
}

export function formatDuration(seconds: number): string {
  const s = Math.max(0, Math.round(seconds));
  if (s < 60) return `${s}s`;
  const mins = Math.floor(s / 60);
  const remSec = s % 60;
  if (mins < 60) {
    return remSec > 0 ? `${mins}m ${remSec}s` : `${mins}m`;
  }
  const hrs = Math.floor(mins / 60);
  const remMin = mins % 60;
  return remMin > 0 ? `${hrs}h ${remMin}m` : `${hrs}h`;
}

export function estimateCampaignDurationSec(
  sendUnitCount: number,
  config: Pick<ScheduleConfig, 'mainIntervalSec' | 'randomEnabled' | 'jitterPercent'>,
): number {
  if (sendUnitCount <= 1) return 0;
  const base = clampIntervalSec(config.mainIntervalSec);
  // Average send takes ~4s of UI work plus interval wait
  return (sendUnitCount - 1) * (base + 4);
}
