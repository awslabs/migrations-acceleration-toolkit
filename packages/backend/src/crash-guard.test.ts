/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * The guard's contract is that the two fault kinds are treated DIFFERENTLY:
 * a stray rejection must not take every in-flight migration down with it, while
 * an uncaught exception must hand the process back to systemd rather than carry
 * on in a state Node tells us not to trust. Both must log a stack — that is what
 * makes the faulting path findable, and its absence is why the deployed outage
 * went undiagnosed for a month.
 *
 * These tests drive the guard's OWN listeners directly rather than
 * `process.emit(...)`. An emit fans out to every listener on the process,
 * including the Vitest worker's own `unhandledRejection` / `uncaughtException`
 * handlers, which would see the fake error and could report it as a real
 * unhandled fault — a test that fails (or passes) for reasons unrelated to the
 * code under test. Capturing the listener the guard installed keeps the blast
 * radius at zero.
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import {
  installCrashGuard,
  logUnhandledFault,
  type CrashGuardOptions,
} from './crash-guard.js';

const disposers: Array<() => void> = [];

afterEach(() => {
  disposers.splice(0).forEach((dispose) => dispose());
  vi.restoreAllMocks();
});

type Listener = (...args: unknown[]) => void;

/**
 * Install the guard and hand back the listeners it just registered, found by
 * diffing the process's listener list across the call. Nothing is emitted and no
 * other listener is touched or removed.
 */
function installAndCapture(opts?: CrashGuardOptions): {
  rejection: Listener;
  exception: Listener;
} {
  const before = {
    rejection: new Set(process.listeners('unhandledRejection')),
    exception: new Set(process.listeners('uncaughtException')),
  };

  const guard = installCrashGuard(opts);
  disposers.push(guard.dispose);
  // Default these helpers to the post-startup state; the startup-specific tests
  // install their own guard and deliberately leave it unmarked.
  guard.markStarted();

  const added = (
    event: 'unhandledRejection' | 'uncaughtException',
    seen: Set<unknown>,
  ): Listener => {
    const fresh = (process as NodeJS.EventEmitter)
      .listeners(event)
      .filter((l) => !seen.has(l));
    expect(
      fresh,
      `expected installCrashGuard to add exactly one ${event} listener`,
    ).toHaveLength(1);
    return fresh[0] as unknown as Listener;
  };

  return {
    rejection: added('unhandledRejection', before.rejection),
    exception: added('uncaughtException', before.exception),
  };
}

describe('crash guard', () => {
  it('logs an unhandled rejection and keeps the process running', () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    const exit = vi.fn();
    const { rejection } = installAndCapture({ exit });

    rejection(new Error('nothing awaited me'));

    expect(errors).toHaveBeenCalledWith(
      expect.stringContaining('[UnhandledRejection]'),
      expect.stringContaining('nothing awaited me'),
    );
    // The whole point: one stray rejection must not end every in-flight migration.
    expect(exit).not.toHaveBeenCalled();
  });

  it('logs an uncaught exception and exits so the supervisor restarts it', () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    const exit = vi.fn();
    const { exception } = installAndCapture({ exit });

    exception(new Error('threw on a timer'));

    expect(errors).toHaveBeenCalledWith(
      expect.stringContaining('[UncaughtException]'),
      expect.stringContaining('threw on a timer'),
    );
    expect(exit).toHaveBeenCalledWith(1);
  });

  /**
   * Regression guard for the review finding: a log-and-continue
   * `uncaughtException` handler turns a fatal startup fault into a permanent
   * outage. `server.ts` calls `server.listen()` with no `'error'` listener, so an
   * EADDRINUSE arrives here; swallowing it left the process alive and never
   * listening, which means systemd's `Restart=always` never fires and the ALB
   * serves 502 forever — strictly worse than a one-second restart.
   */
  it('exits on a fatal listen error rather than becoming a zombie', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const exit = vi.fn();
    const { exception } = installAndCapture({ exit });

    const eaddrinuse = Object.assign(
      new Error('listen EADDRINUSE: address already in use :::2022'),
      { code: 'EADDRINUSE' },
    );
    exception(eaddrinuse);

    expect(exit).toHaveBeenCalledWith(1);
  });

  /**
   * "Keep serving" is only coherent once we are actually serving. A bootstrap
   * promise that rejects before `server.listen` takes effect would otherwise
   * leave the process alive and never listening — systemd never restarts it and
   * the ALB serves 502 indefinitely, the same permanent outage as swallowing an
   * uncaught exception, reached through a promise instead.
   */
  it('exits on a rejection that happens before startup completes', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const exit = vi.fn();
    const guard = installCrashGuard({ exit });
    disposers.push(guard.dispose);

    // markStarted() deliberately NOT called — we are still booting.
    const listeners = process.listeners('unhandledRejection');
    (listeners[listeners.length - 1] as unknown as Listener)(
      new Error('config load rejected during boot'),
    );

    expect(exit).toHaveBeenCalledWith(1);
  });

  it('stops exiting on rejections once startup is marked complete', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const exit = vi.fn();
    const guard = installCrashGuard({ exit });
    disposers.push(guard.dispose);
    const listeners = process.listeners('unhandledRejection');
    const onRejection = listeners[listeners.length - 1] as unknown as Listener;

    guard.markStarted();
    onRejection(new Error('stray rejection while serving'));

    expect(exit).not.toHaveBeenCalled();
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
    const before = {
      rejection: process.listenerCount('unhandledRejection'),
      exception: process.listenerCount('uncaughtException'),
    };

    // Stubbed exit + registered disposer, so a failing assertion below cannot
    // leave a guard installed on the Vitest worker. With the real
    // `process.exit`, a leaked `uncaughtException` listener would turn any later
    // uncaught error in this worker into an immediate exit(1) — killing the
    // worker and surfacing as unrelated failures. That is precisely the
    // cross-test leak this test is about, so it must not be able to cause it.
    const { dispose } = installCrashGuard({ exit: vi.fn() });
    disposers.push(dispose);

    expect(process.listenerCount('unhandledRejection')).toBe(
      before.rejection + 1,
    );
    expect(process.listenerCount('uncaughtException')).toBe(
      before.exception + 1,
    );

    dispose();

    expect(process.listenerCount('unhandledRejection')).toBe(before.rejection);
    expect(process.listenerCount('uncaughtException')).toBe(before.exception);
  });
});
