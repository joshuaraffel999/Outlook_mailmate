import { describe, expect, it } from 'vitest';
import {
  computeNextDelayMs,
  formatDuration,
  getIntervalBoundsSec,
} from '../src/shared/intervalPresets';

describe('intervalPresets', () => {
  it('returns exact interval when random mode is unchecked', () => {
    const cfg = { mainIntervalSec: 60, randomEnabled: false, jitterPercent: 30 };
    expect(getIntervalBoundsSec(cfg)).toEqual({ minSec: 60, maxSec: 60 });
    expect(computeNextDelayMs(cfg, () => 0.1)).toBe(60_000);
    expect(computeNextDelayMs(cfg, () => 0.9)).toBe(60_000);
  });

  it('calculates bounded random intervals around main interval', () => {
    const cfg = { mainIntervalSec: 100, randomEnabled: true, jitterPercent: 30 };
    expect(getIntervalBoundsSec(cfg)).toEqual({ minSec: 70, maxSec: 130 });
    expect(computeNextDelayMs(cfg, () => 0)).toBe(70_000);
    expect(computeNextDelayMs(cfg, () => 0.9999)).toBe(130_000);
  });

  it('clamps very small intervals to safe minimum', () => {
    const cfg = { mainIntervalSec: 2, randomEnabled: true, jitterPercent: 50 };
    const bounds = getIntervalBoundsSec(cfg);
    expect(bounds.minSec).toBeGreaterThanOrEqual(5);
  });

  it('formats durations cleanly', () => {
    expect(formatDuration(45)).toBe('45s');
    expect(formatDuration(90)).toBe('1m 30s');
    expect(formatDuration(3600)).toBe('1h');
  });
});
