/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { describe, it, expect } from 'vitest';
import { backupTimeoutMs } from './backup-timeout.js';

describe('backupTimeoutMs', () => {
  // Node runs a timer set for longer at once, which would stop the backup as it starts.
  it('gives the largest database RDS takes a window Node can time', () => {
    const window = backupTimeoutMs(64 * 1024 ** 4);

    expect(window).toBeGreaterThan(12 * 3_600_000);
    expect(window).toBeLessThanOrEqual(2 ** 31 - 1);
  });
});
