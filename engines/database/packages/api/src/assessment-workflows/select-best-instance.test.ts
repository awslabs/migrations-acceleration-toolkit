/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
/**
 * Unit tests for selectBestInstance — the candidate-ranking step that picks the
 * recommended RDS instance from a filtered list under one of two strategies:
 * optimise-for-cost (default) or optimise-for-license (fewest vCPU first).
 */
import { describe, it, expect, vi } from 'vitest';

// selectBestInstance is pure, but importing rds-client pulls in pricing-client;
// mock it so no network/pricing dataset is touched at import time.
vi.mock('./pricing-client', () => ({
  getOcpuLicenseRates: vi.fn(),
  getPricingMap: vi.fn(),
  getStoragePricing: vi.fn(),
  getInstanceSpecsFromPricing: vi.fn(),
  getInstanceSpecsMapFromPricing: vi.fn(),
}));

import { selectBestInstance } from './rds-client.js';
import type { RdsInstanceSpec } from './types';

function candidate(
  instanceType: string,
  vCPU: number,
  onDemandHourlyUSD: number,
): RdsInstanceSpec {
  return {
    instanceType,
    vCPU,
    memoryGiB: vCPU * 8,
    storageOptions: [],
    pricing: { onDemandHourlyUSD, licenseModel: 'License included' },
  };
}

describe('selectBestInstance', () => {
  it('throws on an empty candidate list', () => {
    expect(() => selectBestInstance([], false, [])).toThrow(
      /empty instanceTypes/,
    );
  });

  describe('optimise for cost (default)', () => {
    it('picks the lowest on-demand cost', () => {
      const trail: string[] = [];
      const chosen = selectBestInstance(
        [
          candidate('db.big', 16, 5),
          candidate('db.cheap', 8, 2),
          candidate('db.mid', 4, 3),
        ],
        false,
        trail,
      );
      expect(chosen.instanceType).toBe('db.cheap');
      expect(trail.join(' ')).toContain('optimise for cost');
    });

    it('breaks ties on cost by choosing the lowest vCPU', () => {
      const trail: string[] = [];
      const chosen = selectBestInstance(
        [candidate('db.hi', 16, 2), candidate('db.lo', 4, 2)],
        false,
        trail,
      );
      expect(chosen.instanceType).toBe('db.lo');
    });
  });

  describe('optimise for license', () => {
    it('picks the lowest vCPU even when it is not the cheapest', () => {
      const trail: string[] = [];
      const chosen = selectBestInstance(
        [candidate('db.cheap-bigcpu', 16, 1), candidate('db.small', 4, 4)],
        true,
        trail,
      );
      expect(chosen.instanceType).toBe('db.small');
      expect(trail.join(' ')).toContain('optimise for license');
    });

    it('breaks ties on vCPU by choosing the lowest cost', () => {
      const trail: string[] = [];
      const chosen = selectBestInstance(
        [candidate('db.pricey', 8, 9), candidate('db.value', 8, 3)],
        true,
        trail,
      );
      expect(chosen.instanceType).toBe('db.value');
    });
  });

  it('does not mutate the input array order', () => {
    const list = [candidate('db.b', 8, 5), candidate('db.a', 4, 2)];
    const before = list.map((c) => c.instanceType);
    selectBestInstance(list, false, []);
    expect(list.map((c) => c.instanceType)).toEqual(before);
  });

  it('treats missing pricing as zero cost', () => {
    const trail: string[] = [];
    const noPrice: RdsInstanceSpec = {
      instanceType: 'db.noprice',
      vCPU: 32,
      memoryGiB: 256,
      storageOptions: [],
      // no pricing → cost defaults to 0, which wins under optimise-for-cost
    };
    const chosen = selectBestInstance(
      [candidate('db.cheap', 4, 1), noPrice],
      false,
      trail,
    );
    expect(chosen.instanceType).toBe('db.noprice');
  });
});
