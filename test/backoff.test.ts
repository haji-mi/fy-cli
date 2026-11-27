import { describe, expect, it } from 'vitest';
import { backoffDelay, parseRetryAfter, DEFAULT_RETRY_POLICY } from '../src/backoff.js';

describe('parseRetryAfter', () => {
  it('parses seconds', () => {
    expect(parseRetryAfter('2')).toBe(2000);
    expect(parseRetryAfter('0')).toBe(0);
  });

  it('parses HTTP dates', () => {
    const now = Date.parse('2026-01-01T00:00:00Z');
    expect(parseRetryAfter('Thu, 01 Jan 2026 00:00:05 GMT', now)).toBe(5000);
    expect(parseRetryAfter('Thu, 01 Jan 2026 00:00:00 GMT', now)).toBe(0);
  });

  it('ignores missing or invalid values', () => {
    expect(parseRetryAfter(null)).toBeUndefined();
    expect(parseRetryAfter('')).toBeUndefined();
    expect(parseRetryAfter('soon')).toBeUndefined();
  });

  it('caps absurd values', () => {
    expect(parseRetryAfter('999999')).toBe(60_000);
  });
});

describe('backoffDelay', () => {
  it('grows exponentially with jitter', () => {
    const policy = { ...DEFAULT_RETRY_POLICY, baseDelayMs: 100, maxDelayMs: 10_000 };
    expect(backoffDelay(0, policy, { random: () => 0 })).toBe(50);
    expect(backoffDelay(1, policy, { random: () => 0 })).toBe(100);
    expect(backoffDelay(2, policy, { random: () => 0 })).toBe(200);
    expect(backoffDelay(10, policy, { random: () => 1 })).toBe(10_000);
  });

  it('stays within jitter bounds', () => {
    const policy = { ...DEFAULT_RETRY_POLICY, baseDelayMs: 400, maxDelayMs: 8000 };
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const low = backoffDelay(attempt, policy, { random: () => 0 });
      const high = backoffDelay(attempt, policy, { random: () => 1 });
      expect(low).toBeGreaterThanOrEqual(Math.round(400 * 2 ** attempt * 0.5));
      expect(high).toBeLessThanOrEqual(Math.min(8000, 400 * 2 ** attempt));
    }
  });

  it('respects Retry-After when larger', () => {
    expect(backoffDelay(0, DEFAULT_RETRY_POLICY, { retryAfterMs: 5000, random: () => 0 })).toBe(5000);
  });

  it('never returns zero', () => {
    expect(backoffDelay(0, { maxRetries: 1, baseDelayMs: 0, maxDelayMs: 0 }, { random: () => 0 })).toBe(1);
  });
});