/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { describe, expect, it } from 'vitest';
import type { WaveStatus } from '../../schema/migrations.js';
import { waveStatusToResourceStatus } from './wave-status-mapping.js';

describe('waveStatusToResourceStatus', () => {
  it('maps executing to in_progress', () => {
    expect(waveStatusToResourceStatus('executing')).toBe('in_progress');
  });

  it.each<WaveStatus>([
    'planned',
    'completed',
    'failed',
    'skipped',
    'cancelled',
  ])('passes %s through unchanged', (status) => {
    expect(waveStatusToResourceStatus(status)).toBe(status);
  });
});
