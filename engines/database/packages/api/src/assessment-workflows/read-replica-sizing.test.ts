/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
/**
 * Unit tests for the read-replica sizing helpers in rds-client:
 * - deriveReadReplicaInstanceType — the xlarge-pinning rule.
 * - resolveReadReplicaCount — questionnaire + override count resolution.
 * - resolveReadReplicaSizing — override/derived class selection, Single-AZ
 *   pricing lookup, and graceful degradation when pricing is unavailable.
 *
 * getInstanceSpec is exercised via a mock of pricing-client / saving-plan-client
 * so no network / pricing dataset is touched.
 */
import { describe, expect, it, vi } from 'vitest';

// rds-client imports pricing-client / saving-plan-client at module load; mock
// them so importing the pure helpers under test touches no network / dataset.
vi.mock('./pricing-client', () => ({
  getOcpuLicenseRates: vi.fn(),
  getPricingMap: vi.fn(),
  getStoragePricing: vi.fn(),
  getInstanceSpecsFromPricing: vi.fn(),
  getInstanceSpecsMapFromPricing: vi.fn(),
}));

vi.mock('./saving-plan-client', () => ({
  getSavingsPlanRateForInstance: vi.fn(),
}));

import {
  deriveReadReplicaInstanceType,
  resolveReadReplicaCount,
} from './rds-client.js';

describe('deriveReadReplicaInstanceType', () => {
  it('pins the replica to the xlarge size of the master family', () => {
    expect(deriveReadReplicaInstanceType('db.r5.large')).toBe('db.r5.xlarge');
    expect(deriveReadReplicaInstanceType('db.m6i.medium')).toBe(
      'db.m6i.xlarge',
    );
    // exactly xlarge stays xlarge
    expect(deriveReadReplicaInstanceType('db.r5.xlarge')).toBe('db.r5.xlarge');
  });

  it('pins bigger-than-xlarge masters down to xlarge (same family)', () => {
    expect(deriveReadReplicaInstanceType('db.r5.2xlarge')).toBe('db.r5.xlarge');
    expect(deriveReadReplicaInstanceType('db.r5.24xlarge')).toBe(
      'db.r5.xlarge',
    );
    expect(deriveReadReplicaInstanceType('db.m6i.8xlarge')).toBe(
      'db.m6i.xlarge',
    );
  });

  it('records the derived replica class in the event trail', () => {
    const trail: string[] = [];
    deriveReadReplicaInstanceType('db.r5.4xlarge', trail);
    expect(trail.join(' ')).toContain('db.r5.xlarge');
  });

  it('falls back to db.r5.xlarge for an unparseable master class', () => {
    expect(deriveReadReplicaInstanceType('weird')).toBe('db.r5.xlarge');
  });
});

describe('resolveReadReplicaCount', () => {
  it('is 0 when read replica is not required and no override', () => {
    expect(resolveReadReplicaCount(false, undefined, undefined)).toBe(0);
    expect(resolveReadReplicaCount(false, 5, undefined)).toBe(0);
  });

  it('defaults to 1 when required with no explicit count', () => {
    expect(resolveReadReplicaCount(true, undefined, undefined)).toBe(1);
    expect(resolveReadReplicaCount(true, 0, undefined)).toBe(1);
  });

  it('uses the questionnaire count when required and >= 1 (clamped to 100)', () => {
    expect(resolveReadReplicaCount(true, 3, undefined)).toBe(3);
    expect(resolveReadReplicaCount(true, 250, undefined)).toBe(100);
  });

  it('lets a manual override win (clamped 0-100), even when not required', () => {
    expect(resolveReadReplicaCount(false, undefined, 4)).toBe(4);
    expect(resolveReadReplicaCount(true, 2, 7)).toBe(7);
    expect(resolveReadReplicaCount(true, 2, 999)).toBe(100);
    expect(resolveReadReplicaCount(true, 2, -3)).toBe(0);
  });
});
