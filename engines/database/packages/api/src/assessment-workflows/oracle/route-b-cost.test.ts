/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { projectRouteBCost } from './route-b-cost';

/** Minimal gp3 Oracle Single-AZ storage SKU fixture. */
const RDS_FIXTURE = {
  formatVersion: 'v1.0',
  products: {
    GP3_STORAGE: {
      sku: 'GP3_STORAGE',
      productFamily: 'Database Storage',
      attributes: {
        databaseEngine: 'Oracle',
        deploymentOption: 'Single-AZ',
        volumeType: 'General Purpose-GP3',
        regionCode: 'test-region',
      },
    },
  },
  terms: {
    OnDemand: {
      GP3_STORAGE: {
        'GP3_STORAGE.TERM': {
          priceDimensions: {
            'GP3_STORAGE.TERM.DIM': {
              unit: 'GB-Mo',
              pricePerUnit: { USD: '0.08' },
            },
          },
        },
      },
    },
    Reserved: {},
  },
};

function mockFetchOnce(payload: unknown) {
  vi.stubGlobal('fetch', vi.fn(async () => ({ json: async () => payload })));
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('projectRouteBCost', () => {
  it('computes stranded GB and projected cost from dump size and gp3 rate', async () => {
    mockFetchOnce(RDS_FIXTURE);
    const projection = await projectRouteBCost(
      'route-b-cost-region-1',
      100,
      undefined,
      12,
    );
    expect(projection?.strandedGbPerDb).toBe(100);
    expect(projection?.ebsGp3PricePerGbMonth).toBe(0.08);
    // 100 GB * $0.08/GB-month * 12 months = $96
    expect(projection?.projectedCostUsd).toBeCloseTo(96, 5);
  });

  it('flags exceedsThreshold when projected cost exceeds the customer threshold', async () => {
    mockFetchOnce(RDS_FIXTURE);
    const projection = await projectRouteBCost(
      'route-b-cost-region-2',
      100,
      50,
      12,
    );
    expect(projection?.exceedsThreshold).toBe(true);
  });

  it('does not flag exceedsThreshold when projected cost is within the customer threshold', async () => {
    mockFetchOnce(RDS_FIXTURE);
    const projection = await projectRouteBCost(
      'route-b-cost-region-3',
      100,
      500,
      12,
    );
    expect(projection?.exceedsThreshold).toBe(false);
  });

  it('does not flag exceedsThreshold when no threshold is supplied', async () => {
    mockFetchOnce(RDS_FIXTURE);
    const projection = await projectRouteBCost(
      'route-b-cost-region-4',
      100,
      undefined,
      12,
    );
    expect(projection?.exceedsThreshold).toBe(false);
  });

  it('defaults retentionMonths to 12 when not supplied', async () => {
    mockFetchOnce(RDS_FIXTURE);
    const projection = await projectRouteBCost(
      'route-b-cost-region-5',
      100,
      undefined,
    );
    expect(projection?.retentionMonths).toBe(12);
  });

  it('returns undefined when gp3 pricing is unavailable for the region', async () => {
    mockFetchOnce({
      formatVersion: 'v1.0',
      products: {},
      terms: { OnDemand: {}, Reserved: {} },
    });
    const projection = await projectRouteBCost(
      'route-b-cost-region-6',
      100,
      undefined,
      12,
    );
    expect(projection).toBeUndefined();
  });
});
