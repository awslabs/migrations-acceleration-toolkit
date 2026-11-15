/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import type {
  Bucket,
  ResolvedTimeRange,
  TimeRange,
} from '../../schema/metrics.js';

/**
 * Resolve a widget `TimeRange` to absolute ISO bounds + a concrete bucket.
 * `from`/`to` each accept an absolute timestamp or a relative "ago" duration
 * (`P30D`, `-P30D`, `PT3H`); `to` defaults to `now`, `bucket` to the auto-derived
 * span. `now` is injected for testability.
 */
export function resolveTimeRange(
  range: TimeRange,
  now: Date,
): ResolvedTimeRange {
  const toMs = range.to ? resolveInstant(range.to, now) : now.getTime();
  const fromMs = resolveInstant(range.from, now);
  if (fromMs > toMs) {
    throw new Error('Time range "from" resolves after "to"');
  }
  return {
    from: new Date(fromMs).toISOString(),
    to: new Date(toMs).toISOString(),
    bucket: range.bucket ?? autoBucket(fromMs, toMs),
  };
}

// A leading `P`/`-P`/`+P` marks a relative duration; anything else is absolute.
function resolveInstant(value: string, now: Date): number {
  const durationMs = parseRelativeDuration(value);
  if (durationMs !== null) return now.getTime() + durationMs;

  const ms = Date.parse(value);
  if (Number.isNaN(ms)) {
    throw new Error(`Invalid time-range bound: ${value}`);
  }
  return ms;
}

const DURATION_RE =
  /^([+-]?)P(?:(\d+(?:\.\d+)?)D)?(?:T(?:(\d+(?:\.\d+)?)H)?(?:(\d+(?:\.\d+)?)M)?(?:(\d+(?:\.\d+)?)S)?)?$/;

const MS = {
  day: 86_400_000,
  hour: 3_600_000,
  minute: 60_000,
  second: 1_000,
};

/**
 * Parse an ISO-8601 duration to a signed millisecond offset, or null if not a
 * duration. A bare `P…` means "ago" (negative), so `P30D` and `-P30D` are
 * equivalent; `+P30D` is into the future. Supports D and T(H/M/S); years/months/
 * weeks are omitted as their length is ambiguous.
 */
export function parseRelativeDuration(value: string): number | null {
  const m = DURATION_RE.exec(value.trim());
  if (!m) return null;
  const [, sign, d, h, min, s] = m;
  if (!d && !h && !min && !s) return null;
  const magnitude =
    Number(d ?? 0) * MS.day +
    Number(h ?? 0) * MS.hour +
    Number(min ?? 0) * MS.minute +
    Number(s ?? 0) * MS.second;
  return sign === '+' ? magnitude : -magnitude;
}

// hour up to ~2 days, day up to ~90 days, month beyond (CloudWatch-like).
export function autoBucket(fromMs: number, toMs: number): Bucket {
  const days = (toMs - fromMs) / MS.day;
  if (days <= 2) return 'hour';
  if (days <= 90) return 'day';
  return 'month';
}
