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
 * it stands for, so the volume stays visible without being paid for. A tail of
 * suppressed repeats with no later occurrence is never reported — the counter is
 * only flushed by the next call for that key — which is the right trade for a
 * log line, but worth knowing when reading the numbers.
 */
export interface ThrottledLogger {
  (key: string, message: string): void;
  /** Suppressed count per key, for tests. */
  suppressed(key: string): number;
  reset(): void;
}

/**
 * Cap on distinct keys held. Callers here key on an error message, which is
 * bounded in practice — but this is a general utility, and a caller that keyed
 * on a path or a request id would otherwise grow these maps without limit in a
 * long-running process.
 *
 * Eviction is by least-recently-*seen*, not least-recently-emitted. A key being
 * actively throttled has an old emit time by definition, so evicting on that
 * would drop precisely the repeating fault this utility exists to collapse —
 * and the next occurrence would then log in full with no suppressed count.
 */
const MAX_KEYS = 256;

/**
 * Human-readable elapsed time that does not round a sub-second gap to zero.
 *
 * Only called for a non-negative delta: a backwards clock is treated as
 * "elapsed" by the suppression test above, which would otherwise make this
 * print "-500ms ago".
 */
function formatElapsed(ms: number): string {
  if (ms < 1_000) return `${Math.round(ms)}ms`;
  if (ms < 60_000) return `${(ms / 1_000).toFixed(ms < 10_000 ? 1 : 0)}s`;
  return `${Math.round(ms / 60_000)}m`;
}

export function createThrottledLogger(
  intervalMs: number,
  emit: (line: string) => void = (line) => console.warn(line),
  // Monotonic by default: wall-clock time can step backwards (an NTP
  // correction), and a negative delta would read as "no time has passed" and
  // suppress the key until the clock caught up.
  now: () => number = () =>
    typeof performance !== 'undefined' ? performance.now() : Date.now(),
): ThrottledLogger {
  const lastEmitted = new Map<string, number>();
  const skipped = new Map<string, number>();
  /** Last time a key was *seen*, emitted or suppressed — drives eviction. */
  const lastSeen = new Map<string, number>();

  /**
   * Drop the stalest keys once over the cap, never the one being handled.
   *
   * `current` is excluded because an injected or coarse clock can tie
   * timestamps, and a stable sort would then be free to pick the key we are
   * about to emit or count — discarding its throttle state and letting the next
   * occurrence log in full.
   */
  const evict = (current: string): void => {
    if (lastSeen.size <= MAX_KEYS) return;
    const stalest = [...lastSeen.entries()]
      .filter(([k]) => k !== current)
      .sort((a, b) => a[1] - b[1])
      .slice(0, lastSeen.size - MAX_KEYS);
    for (const [k] of stalest) {
      lastEmitted.delete(k);
      skipped.delete(k);
      lastSeen.delete(k);
    }
  };

  const log = ((key: string, message: string) => {
    const at = now();
    const last = lastEmitted.get(key);
    // A negative delta means the clock moved backwards; treat it as a full
    // interval rather than suppressing until it catches up.
    lastSeen.set(key, at);
    // Evicted here rather than only after a successful emit: a sink that throws
    // on every call would otherwise keep adding keys with nothing ever pruning
    // them, and the MAX_KEYS bound would not hold.
    evict(key);

    const elapsed = last === undefined ? Infinity : at - last;
    if (elapsed >= 0 && elapsed < intervalMs) {
      skipped.set(key, (skipped.get(key) ?? 0) + 1);
      return;
    }

    const n = skipped.get(key) ?? 0;
    // "since the last report" rather than a window computed from `intervalMs`.
    // The two are not the same: suppressed occurrences accumulate until the
    // *next* occurrence after the interval, and they also accumulate while the
    // sink is failing, so the count can span considerably more than one
    // interval. Stating a window the count may not match is worse than not
    // stating one, and `Math.round(intervalMs / 1000)` additionally printed
    // "0s" for a sub-500ms interval and "1s" for 1400ms.
    const line =
      n > 0
        ? `${message} (${n} further occurrence${n === 1 ? '' : 's'} suppressed since the last report${Number.isFinite(elapsed) && elapsed >= 0 ? `, ${formatElapsed(elapsed)} ago` : ''})`
        : message;

    // Emitted before the state is committed, and the state is committed only if
    // it succeeded: a failing sink then leaves the key un-throttled with its
    // suppressed count intact, so a logging failure cannot silence the fault
    // being reported.
    //
    // Swallowed rather than propagated: the usual caller is a catch block, and
    // throwing from the logger there would mask or replace the original error.
    try {
      emit(line);
    } catch {
      // Counted even though it could not be logged, so the next line that does
      // get through reports the true number rather than silently under-stating
      // how much was lost while the sink was down.
      skipped.set(key, (skipped.get(key) ?? 0) + 1);
      return;
    }
    lastEmitted.set(key, at);
    skipped.delete(key);
  }) as ThrottledLogger;

  log.suppressed = (key: string) => skipped.get(key) ?? 0;
  log.reset = () => {
    lastEmitted.clear();
    skipped.clear();
    lastSeen.clear();
  };
  return log;
}
