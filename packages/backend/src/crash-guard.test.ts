/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * The guard's whole purpose is that the process STAYS UP and says what threw.
 * Both halves matter: surviving is what keeps a stray rejection from wiping out
 * every in-flight migration, and logging the stack is what makes the faulting
 * path findable at all — the deployed outage this was written for went
 * undiagnosed for a month precisely because the stack died with the process.
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { installCrashGuard, logUnhandledFault } from './crash-guard.js';

const disposers: Array<() => void> = [];

afterEach(() => {
  disposers.splice(0).forEach((dispose) => dispose());
  vi.restoreAllMocks();
});

function install(): void {
  disposers.push(installCrashGuard());
}

describe('crash guard', () => {
  it('reports an unhandled rejection instead of letting it end the process', () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    install();

    const fault = new Error('nothing awaited me');
    // Node calls the listeners exactly like this; emitting directly keeps the
    // test from having to actually destabilise the worker.
    process.emit('unhandledRejection', fault, Promise.resolve());

    expect(errors).toHaveBeenCalledWith(
      expect.stringContaining('[UnhandledRejection]'),
      expect.stringContaining('nothing awaited me'),
    );
  });

  it('reports an uncaught exception too', () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    install();

    process.emit('uncaughtException', new Error('threw on a timer'));

    expect(errors).toHaveBeenCalledWith(
      expect.stringContaining('[UncaughtException]'),
      expect.stringContaining('threw on a timer'),
    );
  });

  it('logs the stack, which is what names the faulting path', () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    const fault = new Error('boom');

    logUnhandledFault('UnhandledRejection', fault);

    const [, detail] = errors.mock.calls[0];
    expect(detail).toBe(fault.stack);
    expect(detail).toContain('crash-guard.test');
  });

  it('still reports a non-Error rejection value', () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});

    logUnhandledFault('UnhandledRejection', 'a bare string');

    expect(errors).toHaveBeenCalledWith(
      expect.stringContaining('[UnhandledRejection]'),
      'a bare string',
    );
  });

  it('removes its handlers when disposed, so it cannot leak across tests', () => {
    const before = process.listenerCount('unhandledRejection');
    const dispose = installCrashGuard();
    expect(process.listenerCount('unhandledRejection')).toBe(before + 1);
    dispose();
    expect(process.listenerCount('unhandledRejection')).toBe(before);
  });
});
