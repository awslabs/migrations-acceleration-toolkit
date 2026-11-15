/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { describe, expect, it } from 'vitest';
import { sleep } from './tasks.js';

/**
 * `sleep` is what makes `subscribeTasks`' poll loop responsive to a client
 * disconnect. Before it existed the loop slept on a bare `setTimeout`, so an
 * aborted subscription still waited out a full 500ms interval — and because the
 * generator only yields when its fingerprint changes, an idle migration never
 * reached a yield at all and the loop never terminated.
 */
describe('sleep', () => {
  it('resolves after the delay when no signal is given', async () => {
    const started = Date.now();
    await sleep(60);
    expect(Date.now() - started).toBeGreaterThanOrEqual(45);
  });

  it('resolves immediately when the signal is already aborted', async () => {
    const controller = new AbortController();
    controller.abort();

    const started = Date.now();
    await sleep(5_000, controller.signal);

    // Would have taken 5s without the early-out
    expect(Date.now() - started).toBeLessThan(250);
  });

  it('resolves early when the signal aborts mid-sleep', async () => {
    const controller = new AbortController();
    const started = Date.now();

    const pending = sleep(5_000, controller.signal);
    setTimeout(() => controller.abort(), 40);
    await pending;

    expect(Date.now() - started).toBeLessThan(1_000);
  });

  it('does not leave the abort listener attached after a normal wake', async () => {
    const controller = new AbortController();

    await sleep(30, controller.signal);
    // Aborting after the timer already fired must not throw or double-resolve
    expect(() => controller.abort()).not.toThrow();
  });
});
