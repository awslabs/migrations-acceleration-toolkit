/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { describe, expect, it } from 'vitest';
import { createThrottledLogger } from './log-throttle.js';

/** A logger whose clock and output the test controls. */
function harness(intervalMs = 1_000) {
  const lines: string[] = [];
  let now = 0;
  const log = createThrottledLogger(
    intervalMs,
    (line) => lines.push(line),
    () => now,
  );
  return { lines, log, advance: (ms: number) => (now += ms) };
}

describe('createThrottledLogger', () => {
  it('emits the first occurrence immediately', () => {
    const { lines, log } = harness();

    log('cause', 'something broke');

    expect(lines).toEqual(['something broke']);
  });

  // The behaviour that matters: one corrupt database produced 56,417 identical
  // CloudWatch events because this write runs on every request.
  it('collapses a storm of identical failures into one line', () => {
    const { lines, log } = harness();

    for (let i = 0; i < 10_000; i++)
      log('cause', 'database disk image is malformed');

    expect(lines).toHaveLength(1);
  });

  it('reports how many it stood for on the next emitted line', () => {
    const { lines, log, advance } = harness();
    log('cause', 'boom');
    for (let i = 0; i < 5; i++) log('cause', 'boom');

    advance(1_000);
    log('cause', 'boom');

    expect(lines).toHaveLength(2);
    expect(lines[1]).toContain('5 further occurrences suppressed');
  });

  it('uses the singular for a single suppressed occurrence', () => {
    const { lines, log, advance } = harness();
    log('cause', 'boom');
    log('cause', 'boom');

    advance(1_000);
    log('cause', 'boom');

    expect(lines[1]).toContain('1 further occurrence suppressed');
    expect(lines[1]).not.toContain('occurrences');
  });

  it('emits again once the interval has passed', () => {
    const { lines, log, advance } = harness();

    log('cause', 'boom');
    advance(1_001);
    log('cause', 'boom');

    expect(lines).toHaveLength(2);
  });

  // A second, different fault must not be hidden by the first one's throttle.
  it('throttles each cause independently', () => {
    const { lines, log } = harness();

    log('malformed', 'disk image is malformed');
    log('malformed', 'disk image is malformed');
    log('readonly', 'attempt to write a readonly database');

    expect(lines).toEqual([
      'disk image is malformed',
      'attempt to write a readonly database',
    ]);
  });

  it('resets the suppressed count after emitting', () => {
    const { log, advance } = harness();
    log('cause', 'boom');
    log('cause', 'boom');
    expect(log.suppressed('cause')).toBe(1);

    advance(1_000);
    log('cause', 'boom');

    expect(log.suppressed('cause')).toBe(0);
  });
});
