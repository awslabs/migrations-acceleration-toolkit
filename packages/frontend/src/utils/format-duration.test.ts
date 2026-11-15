/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { describe, it, expect } from 'vitest';
import { formatDuration } from './format-duration';

// The shell shares this formatter with the pilets (`@mat/format-duration` in
// piral.tsx), so a pilet's elapsed time reads as the Platform's durations do.
describe('formatDuration', () => {
  const start = new Date('2026-11-09T00:00:00.000Z');
  const after = (ms: number) => new Date(start.getTime() + ms);
  const S = 1000;
  const M = 60 * S;
  const H = 60 * M;

  it.each([
    ['1 h 2 min', H + 2 * M, '1h 2m'],
    ['4 min 10 s', 4 * M + 10 * S, '4m 10s'],
    ['200 ms', 200, '<1s'],
    ['3 days', 72 * H, '3d'],
  ])('writes %s as %s', (_label, ms, expected) => {
    expect(formatDuration(start, after(ms))).toBe(expected);
  });

  it('reads ISO strings, and counts up to now with no end', () => {
    expect(
      formatDuration('2026-11-09T00:00:00.000Z', '2026-11-09T00:00:59.900Z'),
    ).toBe('59s');
    expect(formatDuration(new Date(Date.now() - 5 * S))).toMatch(/^[4-6]s$/);
  });
});
