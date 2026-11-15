/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { describe, it, expect } from 'vitest';
import {
  IDLE_STOP_POLLS,
  MAX_POLL_ATTEMPTS_CAP,
  MIN_POLL_ATTEMPTS,
  POLL_INTERVAL_MS,
  exportPollAttempts,
  importPollAttempts,
  isStalledIdle,
  pollWindowExhaustedMessage,
  s3DownloadPollAttempts,
} from './poll-window.js';

const GB = 1024 ** 3;

describe('poll window sizing', () => {
  // The floor is what every step used before the window was derived (I-7), so a
  // migration that fit in the old flat hour must still fit.
  it('never returns less than the previous flat one-hour window', () => {
    expect(importPollAttempts(1024)).toBe(MIN_POLL_ATTEMPTS);
    expect(importPollAttempts(GB)).toBe(MIN_POLL_ATTEMPTS);
    expect(exportPollAttempts(0.5)).toBe(MIN_POLL_ATTEMPTS);
    expect(s3DownloadPollAttempts(GB)).toBe(MIN_POLL_ATTEMPTS);
  });

  // The whole point of I-7: a production dump must get more than an hour.
  it('scales past the floor for a production-sized dump', () => {
    const attempts = importPollAttempts(500 * GB);
    expect(attempts).toBeGreaterThan(MIN_POLL_ATTEMPTS);
    // 500 GB at 2 GB/min = 250 min, x4 safety = 1000 min = 6000 attempts,
    // which the cap trims.
    expect(attempts).toBe(MAX_POLL_ATTEMPTS_CAP);
  });

  it('caps the window so a stalled step still terminates', () => {
    expect(importPollAttempts(100_000 * GB)).toBe(MAX_POLL_ATTEMPTS_CAP);
    expect(exportPollAttempts(100_000)).toBe(MAX_POLL_ATTEMPTS_CAP);
    expect((MAX_POLL_ATTEMPTS_CAP * POLL_INTERVAL_MS) / 3_600_000).toBe(12);
  });

  // A missing ContentLength must degrade to the old behaviour, not to no window.
  it('falls back to the floor when the size is unknown or nonsense', () => {
    expect(importPollAttempts(undefined)).toBe(MIN_POLL_ATTEMPTS);
    expect(importPollAttempts(0)).toBe(MIN_POLL_ATTEMPTS);
    expect(importPollAttempts(-1)).toBe(MIN_POLL_ATTEMPTS);
    expect(exportPollAttempts(undefined)).toBe(MIN_POLL_ATTEMPTS);
    expect(s3DownloadPollAttempts(undefined)).toBe(MIN_POLL_ATTEMPTS);
  });

  // S3->EBS copies faster than DataPump imports, so at the same size the
  // download window is the shorter of the two.
  it('sizes the S3 download window below the Import window at the same size', () => {
    const size = 200 * GB;
    expect(s3DownloadPollAttempts(size)).toBeLessThan(importPollAttempts(size));
  });
});

describe('pollWindowExhaustedMessage', () => {
  // Reading the old wording as "the job failed" is what leads to re-running a
  // non-idempotent Import over a live one, so the message has to say otherwise.
  it('states that the job is probably still running, not that it failed', () => {
    const message = pollWindowExhaustedMessage({
      what: 'DataPump Import job mat-import-x',
      attempts: 360,
      advice: 'Do the thing.',
    });
    expect(message).toContain('1.0h');
    expect(message).toContain('NOT a report that the job failed');
    expect(message).toContain('Do the thing.');
  });

  it('does not call the job still running once the caller tried to stop it', () => {
    const message = pollWindowExhaustedMessage({
      what: 'DataPump Export job mat-export-x',
      attempts: 360,
      advice: 'MAT stopped it.',
      stopAttempted: true,
    });
    expect(message).toContain('It had not failed');
    expect(message).toContain('MAT tried to stop it');
    expect(message).not.toContain('very likely still working');
    expect(message).toContain('MAT stopped it.');
  });
});

describe('isStalledIdle', () => {
  it('counts IDLING only when no worker is left', () => {
    expect(isStalledIdle('IDLING', 1)).toBe(true);
    expect(isStalledIdle('IDLING', 2)).toBe(false);
    expect(isStalledIdle('EXECUTING', 1)).toBe(false);
  });

  it('does not count when the worker count is unknown', () => {
    expect(isStalledIdle('IDLING', undefined)).toBe(false);
  });

  it('waits 5 minutes before stopping', () => {
    expect(IDLE_STOP_POLLS * POLL_INTERVAL_MS).toBe(5 * 60_000);
  });
});
