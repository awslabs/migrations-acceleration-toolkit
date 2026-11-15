/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { describe, expect, it } from 'vitest';
import {
  autoBucket,
  parseRelativeDuration,
  resolveTimeRange,
} from './time-range.js';

const NOW = new Date('2026-06-30T00:00:00Z');

describe('parseRelativeDuration', () => {
  it('treats a bare P… as "ago" (negative offset)', () => {
    expect(parseRelativeDuration('P30D')).toBe(-30 * 86_400_000);
  });

  it('treats -P… the same as bare (ago)', () => {
    expect(parseRelativeDuration('-P30D')).toBe(-30 * 86_400_000);
  });

  it('treats +P… as into the future', () => {
    expect(parseRelativeDuration('+P1D')).toBe(86_400_000);
  });

  it('parses hour/minute/second via the T section', () => {
    expect(parseRelativeDuration('PT3H')).toBe(-3 * 3_600_000);
    expect(parseRelativeDuration('PT90M')).toBe(-90 * 60_000);
  });

  it('returns null for absolute dates and empty durations', () => {
    expect(parseRelativeDuration('2026-06-01')).toBeNull();
    expect(parseRelativeDuration('2026-06-01T10:00:00Z')).toBeNull();
    expect(parseRelativeDuration('P')).toBeNull();
    expect(parseRelativeDuration('not-a-duration')).toBeNull();
  });
});

describe('autoBucket', () => {
  const day = 86_400_000;
  it('picks hour for spans up to ~2 days', () => {
    expect(autoBucket(0, 1 * day)).toBe('hour');
    expect(autoBucket(0, 2 * day)).toBe('hour');
  });
  it('picks day for spans up to ~90 days', () => {
    expect(autoBucket(0, 7 * day)).toBe('day');
    expect(autoBucket(0, 90 * day)).toBe('day');
  });
  it('picks month beyond ~90 days', () => {
    expect(autoBucket(0, 120 * day)).toBe('month');
  });
});

describe('resolveTimeRange', () => {
  it('resolves a relative from with to defaulting to now', () => {
    const r = resolveTimeRange({ from: '-P30D' }, NOW);
    expect(r.to).toBe('2026-06-30T00:00:00.000Z');
    expect(r.from).toBe('2026-05-31T00:00:00.000Z');
    expect(r.bucket).toBe('day'); // 30-day span → day
  });

  it('auto-buckets a 2-day relative range to hour', () => {
    const r = resolveTimeRange({ from: '-P2D' }, NOW);
    expect(r.bucket).toBe('hour');
  });

  it('passes absolute bounds through and honours an explicit bucket', () => {
    const r = resolveTimeRange(
      { from: '2026-06-01', to: '2026-06-10', bucket: 'month' },
      NOW,
    );
    expect(r.from).toBe('2026-06-01T00:00:00.000Z');
    expect(r.to).toBe('2026-06-10T00:00:00.000Z');
    expect(r.bucket).toBe('month'); // explicit override wins over auto (would be day)
  });

  it('supports a relative to as well (e.g. ending a day ago)', () => {
    const r = resolveTimeRange({ from: '-P2D', to: '-P1D' }, NOW);
    expect(r.from).toBe('2026-06-28T00:00:00.000Z');
    expect(r.to).toBe('2026-06-29T00:00:00.000Z');
  });

  it('throws when from resolves after to', () => {
    expect(() => resolveTimeRange({ from: '+P1D', to: '-P1D' }, NOW)).toThrow();
  });

  it('throws on an unparseable bound', () => {
    expect(() => resolveTimeRange({ from: 'nonsense' }, NOW)).toThrow();
  });
});
