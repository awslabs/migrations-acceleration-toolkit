/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { describe, expect, it } from 'vitest';
import type { WaveStatus } from '../../schema/migrations.js';
import { evaluateWaveStart } from './wave-start-eligibility.js';

describe('evaluateWaveStart', () => {
  it('starts a planned wave, and does not call it a re-run', () => {
    expect(evaluateWaveStart('planned', 'running')).toEqual({
      startable: true,
      isRerun: false,
    });
  });

  // I-37: this is the case that used to be rejected outright.
  it('re-runs a failed wave', () => {
    expect(evaluateWaveStart('failed', 'running')).toEqual({
      startable: true,
      isRerun: true,
    });
  });

  // A single-wave migration aggregates to `failed` the moment its only wave
  // fails, so the re-run path has to accept that state — refusing it would put
  // the fix back out of reach for exactly the migrations that need it most.
  it('re-runs a failed wave even once the migration has aggregated to failed', () => {
    expect(evaluateWaveStart('failed', 'failed')).toEqual({
      startable: true,
      isRerun: true,
    });
  });

  it('refuses a failed wave on a cancelled migration', () => {
    const result = evaluateWaveStart('failed', 'cancelled');
    expect(result.startable).toBe(false);
    expect(result).toHaveProperty('reason', 'migration is cancelled');
  });

  it.each<WaveStatus>(['executing', 'completed', 'skipped', 'cancelled'])(
    'refuses a %s wave',
    (status) => {
      const result = evaluateWaveStart(status, 'running');
      expect(result.startable).toBe(false);
      expect(result).toHaveProperty('reason', `status: ${status}`);
    },
  );
});
