/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  getInstanceSpecsFromPricing,
  getInstanceSpecsMapFromPricing,
  getPricingMap,
  getStoragePricing,
} from './pricing-client';

/**
 * Minimal slice of the `AmazonRDS` pricing offer covering the "Database
 * Instance" product family plus its OnDemand and Reserved terms. Exercises the
 * instance-price map builder: on-demand rate parsing, reserved-term effective
 * hourly math, engine-specific vCPU counts, and the attribute-driven
 * `unbundledLicensing` flag.
 */
const RDS_FIXTURE = {
  formatVersion: 'v1.0',
  products: {
    // Oracle instance, bundled license, 8 vCPU.
    ORA_R5: {
      sku: 'ORA_R5',
      productFamily: 'Database Instance',
      attributes: {
        instanceType: 'db.r5.2xlarge',
        regionCode: 'test-region',
        databaseEngine: 'Oracle',
        databaseEdition: 'Enterprise',
        licenseModel: 'Bring your own license',
        deploymentOption: 'Single-AZ',
        vcpu: '8',
        memory: '64 GiB',
        // No unbundledLicensing attribute → undefined.
      },
    },
    // SQL Server instance, unbundled license (half-core vCPU = 16).
    SQL_R8I: {
      sku: 'SQL_R8I',
      productFamily: 'Database Instance',
      attributes: {
        instanceType: 'db.r8i.8xlarge',
        regionCode: 'test-region',
        databaseEngine: 'SQL Server',
        databaseEdition: 'Standard',
        licenseModel: 'License included',
        deploymentOption: 'Single-AZ',
        unbundledLicensing: 'TRUE',
        vcpu: '16',
        memory: '256 GiB',
      },
    },
    // A non-instance product family that must be ignored by the instance builder.
    STORAGE_NOISE: {
      sku: 'STORAGE_NOISE',
      productFamily: 'Database Storage',
      attributes: {
        databaseEngine: 'SQL Server',
        volumeType: 'General Purpose-GP3',
        regionCode: 'test-region',
      },
    },
  },
  terms: {
    OnDemand: {
      ORA_R5: {
        'ORA_R5.OD': {
          priceDimensions: {
            'ORA_R5.OD.1': { unit: 'Hrs', pricePerUnit: { USD: '1.5000000' } },
          },
        },
      },
      SQL_R8I: {
        'SQL_R8I.OD': {
          priceDimensions: {
            'SQL_R8I.OD.1': { unit: 'Hrs', pricePerUnit: { USD: '4.0000000' } },
          },
        },
      },
    },
    Reserved: {
      ORA_R5: {
        // 3-year, full upfront: upfront amortised over 3*24*365 hours.
        'ORA_R5.RES3': {
          termAttributes: {
            LeaseContractLength: '3yr',
            PurchaseOption: 'All Upfront',
            OfferingClass: 'standard',
          },
          priceDimensions: {
            'ORA_R5.RES3.UP': {
              unit: 'Quantity',
              pricePerUnit: { USD: '26280.0000000' },
            },
            'ORA_R5.RES3.HR': {
              unit: 'Hrs',
              pricePerUnit: { USD: '0.0000000' },
            },
          },
        },
      },
    },
  },
};

function mockFetchOnce(payload: unknown) {
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => ({ json: async () => payload })),
  );
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('getPricingMap (instance price map)', () => {
  it('parses instance attributes, on-demand rate and unbundled flag', async () => {
    mockFetchOnce(RDS_FIXTURE);
    const map = await getPricingMap('inst-basic');
    expect(map).toBeDefined();

    const ora = map!.get('ORA_R5');
    expect(ora?.instanceType).toBe('db.r5.2xlarge');
    expect(ora?.vcpu).toBe(8);
    expect(ora?.memoryGiB).toBe(64);
    expect(ora?.onDemandHourlyUSD).toBe(1.5);
    // Attribute absent → undefined (neither true nor false).
    expect(ora?.unbundledLicensing).toBeUndefined();

    const sql = map!.get('SQL_R8I');
    expect(sql?.unbundledLicensing).toBe(true);
    expect(sql?.vcpu).toBe(16);
  });

  it('ignores non-instance product families', async () => {
    mockFetchOnce(RDS_FIXTURE);
    const map = await getPricingMap('inst-noise');
    expect(map!.has('STORAGE_NOISE')).toBe(false);
  });

  it('computes the effective hourly rate for a 3-year full-upfront reserved term', async () => {
    mockFetchOnce(RDS_FIXTURE);
    const map = await getPricingMap('inst-reserved');
    const ora = map!.get('ORA_R5');
    expect(ora?.reserved).toHaveLength(1);
    const res = ora!.reserved[0];
    expect(res.leaseContractLength).toBe('3yr');
    // 26280 upfront / (3 * 24 * 365) = 1.0 per hour, plus 0 hourly.
    expect(res.effectiveHourlyUSD).toBeCloseTo(1.0, 5);
  });

  it('caches per region: a second call does not re-fetch', async () => {
    const fetchMock = vi.fn(async () => ({ json: async () => RDS_FIXTURE }));
    vi.stubGlobal('fetch', fetchMock);
    await getPricingMap('inst-cache');
    await getPricingMap('inst-cache');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('dedupes concurrent cold loads into a single fetch (in-flight dedup)', async () => {
    // Delay the fetch so both callers overlap before either resolves — without
    // dedup each would miss the (empty) cache and issue its own request.
    const fetchMock = vi.fn(
      () =>
        new Promise((resolve) =>
          setTimeout(() => resolve({ json: async () => RDS_FIXTURE }), 20),
        ),
    );
    vi.stubGlobal('fetch', fetchMock);
    const [a, b] = await Promise.all([
      getPricingMap('inst-dedup'),
      getPricingMap('inst-dedup'),
    ]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(a).toBeDefined();
    expect(b).toBeDefined();
  });

  it('does not poison the cache on failure: a later call retries and succeeds', async () => {
    const fetchMock = vi
      .fn()
      .mockRejectedValueOnce(new Error('pricing fetch failed'))
      .mockResolvedValue({ json: async () => RDS_FIXTURE });
    vi.stubGlobal('fetch', fetchMock);
    await expect(getPricingMap('inst-fail-retry')).rejects.toThrow(
      'pricing fetch failed',
    );
    // In-flight ref was cleared on settle, so the retry issues a fresh fetch
    // instead of awaiting the already-rejected promise.
    const map = await getPricingMap('inst-fail-retry');
    expect(map!.get('ORA_R5')?.instanceType).toBe('db.r5.2xlarge');
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});

describe('getInstanceSpecsFromPricing', () => {
  it('returns vCPU/memory for a matching instance type', async () => {
    mockFetchOnce(RDS_FIXTURE);
    const spec = await getInstanceSpecsFromPricing(
      'spec-basic',
      'db.r5.2xlarge',
    );
    expect(spec).toEqual({ vCPU: 8, memoryGiB: 64 });
  });

  it('filters by database engine when supplied', async () => {
    mockFetchOnce(RDS_FIXTURE);
    // db.r5.2xlarge exists only under Oracle, so a SQL Server lookup misses.
    const spec = await getInstanceSpecsFromPricing(
      'spec-engine',
      'db.r5.2xlarge',
      'SQL Server',
    );
    expect(spec).toBeUndefined();
  });

  it('returns undefined for an unknown instance type', async () => {
    mockFetchOnce(RDS_FIXTURE);
    const spec = await getInstanceSpecsFromPricing(
      'spec-miss',
      'db.none.large',
    );
    expect(spec).toBeUndefined();
  });
});

describe('getInstanceSpecsMapFromPricing', () => {
  it('builds an engine-specific instance→spec map', async () => {
    mockFetchOnce(RDS_FIXTURE);
    const map = await getInstanceSpecsMapFromPricing('map-sql', 'SQL Server');
    expect(map.get('db.r8i.8xlarge')).toEqual({ vCPU: 16, memoryGiB: 256 });
    // Oracle-only instance is excluded from a SQL Server map.
    expect(map.has('db.r5.2xlarge')).toBe(false);
  });

  it('returns an empty map for an engine with no instances', async () => {
    mockFetchOnce(RDS_FIXTURE);
    const map = await getInstanceSpecsMapFromPricing('map-empty', 'MariaDB');
    expect(map.size).toBe(0);
  });
});

describe('getStoragePricing lookup misses', () => {
  it('returns undefined when the storage key is not present', async () => {
    mockFetchOnce(RDS_FIXTURE);
    // The fixture has a gp3 SQL Server SKU but no io2 entry.
    const rates = await getStoragePricing(
      'store-miss',
      'io2',
      'SQL Server',
      'Single-AZ',
    );
    expect(rates).toBeUndefined();
  });
});
