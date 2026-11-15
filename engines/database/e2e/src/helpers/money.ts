/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { expect } from '@playwright/test';

/**
 * Parse a displayed money string like `$1,234.56` (or a bare number) into a
 * number. Returns NaN for empty / `-` placeholders.
 */
export function parseMoney(text: string | null | undefined): number {
  if (text == null) return NaN;
  const cleaned = text.replace(/[$,\s]/g, '').trim();
  if (cleaned === '' || cleaned === '-') return NaN;
  return Number(cleaned);
}

/** Parse the first `$<number>` occurrence in a string (e.g. a trail line). */
export function firstMoney(text: string): number | undefined {
  const m = text.match(/\$\s*([\d,]+(?:\.\d+)?)/);
  return m ? Number(m[1].replace(/,/g, '')) : undefined;
}

export interface Tolerance {
  /** Absolute tolerance in dollars. */
  absTol?: number;
  /** Relative tolerance as a fraction (0.01 = 1%). */
  relTol?: number;
}

/**
 * Assert two dollar amounts are equal within a tolerance. The displayed cell is
 * rounded to cents while the recomputed value is full-precision float math, so a
 * small absolute tolerance plus a relative tolerance covers rounding without
 * hiding real discrepancies.
 */
export function assertClose(
  actual: number,
  expected: number,
  { absTol = 1.0, relTol = 0.01 }: Tolerance = {},
  message?: string,
): void {
  const tol = Math.max(absTol, Math.abs(expected) * relTol);
  const diff = Math.abs(actual - expected);
  expect(
    diff <= tol,
    `${message ?? 'value'}: expected ${expected} ± ${tol} but got ${actual} (diff ${diff})`,
  ).toBe(true);
}
