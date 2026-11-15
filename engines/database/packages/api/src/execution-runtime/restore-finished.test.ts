/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { describe, expect, it } from 'vitest';
import { isFinalLogOfRun } from './restore-finished.js';

describe('isFinalLogOfRun', () => {
  const finalLog = {
    fileName: 'Sales_20261023030000000_480_final.trn',
    takenAt: '2026-10-23T03:00:00.000Z',
    firstLsn: 480n,
    final: true,
    sizeBytes: 1,
    uploadedAt: new Date('2026-10-23T03:01:00Z'),
  };

  it("takes a final log backup of a server you back up as this run's only once taken after MAT asked for it", () => {
    const asked = (requestedAt: string | undefined) =>
      isFinalLogOfRun(finalLog, 'Sales', {
        takenBy: 'you',
        requestedAt: requestedAt ? new Date(requestedAt) : undefined,
      });

    expect(asked('2026-10-23T02:55:00Z')).toBe(true);
    expect(asked('2026-10-23T03:30:00Z')).toBe(false);
    // Without the record of when it asked, MAT cannot tell it from an earlier run's.
    expect(asked(undefined)).toBe(false);
  });
});
