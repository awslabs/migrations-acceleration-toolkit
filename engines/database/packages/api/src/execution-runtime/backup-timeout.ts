/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */

const MIN_BACKUP_TIMEOUT_MS = 60 * 60_000;
/** Slower than a backup to a busy disk or across a slow link goes. */
const SLOWEST_BACKUP_BYTES_PER_SECOND = 8 * 1024 ** 2;
/** Node runs a timer set for longer at once. */
const MAX_TIMER_MS = 2 ** 31 - 1;

/**
 * How long MAT waits for a backup of a database that uses `usedBytes`: as
 * long as it takes at the slowest rate MAT expects, so that MAT stops only a
 * backup that has stalled.
 */
export function backupTimeoutMs(usedBytes: number): number {
  if (!Number.isFinite(usedBytes)) return MIN_BACKUP_TIMEOUT_MS;
  const atSlowestRate = Math.ceil(
    (usedBytes / SLOWEST_BACKUP_BYTES_PER_SECOND) * 1000,
  );
  return Math.min(MAX_TIMER_MS, Math.max(MIN_BACKUP_TIMEOUT_MS, atSlowestRate));
}
