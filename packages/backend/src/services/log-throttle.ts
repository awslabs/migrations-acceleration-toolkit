/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * A log line that collapses a repeating fault into one entry per interval.
 *
 * Written after a corrupt `permissions.db` produced **56,417** identical
 * CloudWatch events — a full error object, with stack, logged from a per-request
 * bookkeeping write. The fault deserved one line and an alarm, not a log stream
 * growing by a stack trace a second.
 *
 * Repeats are counted, not dropped: the next line that does emit says how many
 * it stands for, so the volume stays visible without being paid for.
 */
export interface ThrottledLogger {
  (key: string, message: string): void;
  /** Suppressed count per key, for tests. */
  suppressed(key: string): number;
  reset(): void;
}

export function createThrottledLogger(
  intervalMs: number,
  emit: (line: string) => void = (line) => console.warn(line),
  now: () => number = () => Date.now(),
): ThrottledLogger {
  const lastEmitted = new Map<string, number>();
  const skipped = new Map<string, number>();

  const log = ((key: string, message: string) => {
    const at = now();
    const last = lastEmitted.get(key);
    if (last !== undefined && at - last < intervalMs) {
      skipped.set(key, (skipped.get(key) ?? 0) + 1);
      return;
    }
    const n = skipped.get(key) ?? 0;
    lastEmitted.set(key, at);
    skipped.delete(key);
    emit(
      n > 0
        ? `${message} (${n} further occurrence${n === 1 ? '' : 's'} suppressed in the last ${Math.round(intervalMs / 1000)}s)`
        : message,
    );
  }) as ThrottledLogger;

  log.suppressed = (key: string) => skipped.get(key) ?? 0;
  log.reset = () => {
    lastEmitted.clear();
    skipped.clear();
  };
  return log;
}
