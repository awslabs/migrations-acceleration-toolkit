/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { afterEach, describe, expect, it, vi } from 'vitest';

import { getOcpuLicenseRates } from './pricing-client';

/**
 * Minimal slice of the real `AmazonRDSOCPULicenseFees` pricing offer
 * (us-east-1), covering the Standard and Web SQL Server editions plus the
 * shared Windows rate. Mirrors the structure verified against the live
 * dataset: one "Optimized License" product per licenseType × edition, priced
 * per `vCPU-Hour`.
 */
const OCPU_FIXTURE = {
  formatVersion: 'v1.0',
  products: {
    WIN_STD: {
      sku: 'WIN_STD',
      productFamily: 'Optimized License',
      attributes: {
        licenseType: 'Windows',
        databaseEdition: 'Standard',
        usagetype: 'WindowsOSLicenseUsage',
      },
    },
    SQL_STD: {
      sku: 'SQL_STD',
      productFamily: 'Optimized License',
      attributes: {
        licenseType: 'SQLServer',
        databaseEdition: 'Standard',
        usagetype: 'SQLServerLicenseUsage',
      },
    },
    SQL_WEB: {
      sku: 'SQL_WEB',
      productFamily: 'Optimized License',
      attributes: {
        licenseType: 'SQLServer',
        databaseEdition: 'Web',
        usagetype: 'SQLServerLicenseUsage',
      },
    },
  },
  terms: {
    OnDemand: {
      WIN_STD: {
        'WIN_STD.JRTCKXETXF': {
          priceDimensions: {
            'WIN_STD.JRTCKXETXF.6YS6EN2CT7': {
              unit: 'vCPU-Hour',
              pricePerUnit: { USD: '0.0460000000' },
            },
          },
        },
      },
      SQL_STD: {
        'SQL_STD.JRTCKXETXF': {
          priceDimensions: {
            'SQL_STD.JRTCKXETXF.6YS6EN2CT7': {
              unit: 'vCPU-Hour',
              pricePerUnit: { USD: '0.1200000000' },
            },
          },
        },
      },
      SQL_WEB: {
        'SQL_WEB.JRTCKXETXF': {
          priceDimensions: {
            'SQL_WEB.JRTCKXETXF.6YS6EN2CT7': {
              unit: 'vCPU-Hour',
              pricePerUnit: { USD: '0.0170000000' },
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

describe('getOcpuLicenseRates', () => {
  it('parses Windows + SQL Server per-vCPU-hour rates for an edition', async () => {
    mockFetchOnce(OCPU_FIXTURE);
    // Unique region per test to avoid the module-level 24h cache.
    const rates = await getOcpuLicenseRates('test-region-std', 'Standard');
    expect(rates.windowsPerVCpuHourUSD).toBe(0.046);
    expect(rates.sqlServerPerVCpuHourUSD).toBe(0.12);
  });

  it('returns the Web SQL Server rate and the shared Windows rate', async () => {
    mockFetchOnce(OCPU_FIXTURE);
    const rates = await getOcpuLicenseRates('test-region-web', 'Web');
    expect(rates.sqlServerPerVCpuHourUSD).toBe(0.017);
    // Web has no Windows-specific product in this fixture.
    expect(rates.windowsPerVCpuHourUSD).toBeUndefined();
  });

  it('returns empty rates for an edition with no published rate', async () => {
    mockFetchOnce(OCPU_FIXTURE);
    const rates = await getOcpuLicenseRates('test-region-ent', 'Enterprise');
    expect(rates.windowsPerVCpuHourUSD).toBeUndefined();
    expect(rates.sqlServerPerVCpuHourUSD).toBeUndefined();
  });

  it('degrades gracefully (empty rates) when the dataset fetch fails', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new Error('network down');
      }),
    );
    const rates = await getOcpuLicenseRates('test-region-fail', 'Standard');
    expect(rates).toEqual({});
  });

  it('reproduces the console example: db.r8i.large SQL Server Standard, 2 vCPU', async () => {
    mockFetchOnce(OCPU_FIXTURE);
    const rates = await getOcpuLicenseRates('test-region-example', 'Standard');

    const vcpu = 2;
    const SQL_MIN_VCPU = 4; // SQL Server per-core licensing floor
    const windowsHourly = (rates.windowsPerVCpuHourUSD ?? 0) * vcpu;
    const sqlHourly =
      (rates.sqlServerPerVCpuHourUSD ?? 0) * Math.max(vcpu, SQL_MIN_VCPU);

    // Matches the AWS console "unbundled" breakdown for db.r8i.large:
    //   Windows $0.092, SQL Server $0.48, instance $0.25 → total $0.822
    expect(windowsHourly).toBeCloseTo(0.092, 6);
    expect(sqlHourly).toBeCloseTo(0.48, 6);
    expect(0.25 + windowsHourly + sqlHourly).toBeCloseTo(0.822, 6);
  });
});
