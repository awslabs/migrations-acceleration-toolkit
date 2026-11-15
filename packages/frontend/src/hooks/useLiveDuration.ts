/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
/**
 * useLiveDuration — Re-renders every minute to show a live duration.
 *
 * Returns a formatted duration string (e.g. "3h 12m") that updates
 * every minute while the timer is active (endedAt is null/undefined).
 * Once endedAt is set, the interval stops and the final duration is returned.
 * Returns null if startedAt is not provided.
 */

import { useEffect, useState } from 'react';
import { formatDuration } from '../utils/format-duration';

const ONE_MINUTE_MS = 60 * 1000;

export function useLiveDuration(
  startedAt?: string | null,
  endedAt?: string | null,
): string | null {
  const [, setTick] = useState(0);

  useEffect(() => {
    if (!startedAt || endedAt) return;
    const id = setInterval(() => setTick((n) => n + 1), ONE_MINUTE_MS);
    return () => clearInterval(id);
  }, [startedAt, endedAt]);

  if (!startedAt) return null;
  return formatDuration(startedAt, endedAt);
}
