/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { afterEach, describe, expect, it, vi } from 'vitest';

import { getStoragePricing } from './pricing-client';

/**
 * Minimal slice of the real `AmazonRDS` pricing offer (us-east-1) covering the
 * gp3 storage/IOPS/throughput SKUs for SQL Server. It mirrors a quirk of the
 * live dataset that caused a cost-omission bug:
 *
 *   - Single-AZ exposes the gp3 "Provisioned IOPS" SKU with NO `volumeType`
 *     (resolved via `groupDescription`), so it always parsed correctly.
 *   - Multi-AZ exposes the gp3 "Provisioned IOPS" SKU with an explicit
 *     `volumeType: 'General Purpose-GP3'` and NO `groupDescription`-only
 *     variant, so the parser dropped it and the IOPS rate went missing —
 *     silently under-billing every Multi-AZ gp3 estimate above the 3,000 IOPS
 *     baseline.
 */
const RDS_FIXTURE = {
  formatVersion: 'v1.0',
  products: {
    // ---- Single-AZ (groupDescription-only IOPS SKU) ----
    GP3_STORAGE_SINGLE: {
      sku: 'GP3_STORAGE_SINGLE',
      productFamily: 'Database Storage',
      attributes: {
        databaseEngine: 'SQL Server',
        deploymentOption: 'Single-AZ',
        volumeType: 'General Purpose-GP3',
        regionCode: 'test-region',
      },
    },
    GP3_IOPS_SINGLE: {
      sku: 'GP3_IOPS_SINGLE',
      productFamily: 'Provisioned IOPS',
      attributes: {
        databaseEngine: 'SQL Server',
        deploymentOption: 'Single-AZ',
        // No volumeType — resolved via groupDescription.
        groupDescription: 'RDS Provisioned GP3 IOPS',
        regionCode: 'test-region',
      },
    },
    GP3_TPUT_SINGLE: {
      sku: 'GP3_TPUT_SINGLE',
      productFamily: 'Provisioned Throughput',
      attributes: {
        databaseEngine: 'SQL Server',
        deploymentOption: 'Single-AZ',
        volumeType: 'General Purpose-GP3',
        regionCode: 'test-region',
      },
    },
    // ---- Multi-AZ (explicit-volumeType IOPS SKU — the regressed case) ----
    GP3_STORAGE_MULTI: {
      sku: 'GP3_STORAGE_MULTI',
      productFamily: 'Database Storage',
      attributes: {
        databaseEngine: 'SQL Server',
        deploymentOption: 'Multi-AZ',
        volumeType: 'General Purpose-GP3',
        regionCode: 'test-region',
      },
    },
    GP3_IOPS_MULTI: {
      sku: 'GP3_IOPS_MULTI',
      productFamily: 'Provisioned IOPS',
      attributes: {
        databaseEngine: 'SQL Server',
        deploymentOption: 'Multi-AZ',
        // Explicit volumeType, NO groupDescription-only fallback SKU.
        volumeType: 'General Purpose-GP3',
        groupDescription: 'RDS Provisioned GP3 IOPS',
        regionCode: 'test-region',
      },
    },
    GP3_TPUT_MULTI: {
      sku: 'GP3_TPUT_MULTI',
      productFamily: 'Provisioned Throughput',
      attributes: {
        databaseEngine: 'SQL Server',
        deploymentOption: 'Multi-AZ',
        volumeType: 'General Purpose-GP3',
        regionCode: 'test-region',
      },
    },
  },
  terms: {
    OnDemand: {
      GP3_STORAGE_SINGLE: priceTerm(
        'GP3_STORAGE_SINGLE',
        'GB-Mo',
        '0.1150000000',
      ),
      GP3_IOPS_SINGLE: priceTerm('GP3_IOPS_SINGLE', 'IOPS-Mo', '0.0200000000'),
      GP3_TPUT_SINGLE: priceTerm('GP3_TPUT_SINGLE', 'MBPS-Mo', '0.0800000000'),
      GP3_STORAGE_MULTI: priceTerm(
        'GP3_STORAGE_MULTI',
        'GB-Mo',
        '0.2300000000',
      ),
      GP3_IOPS_MULTI: priceTerm('GP3_IOPS_MULTI', 'IOPS-Mo', '0.0400000000'),
      GP3_TPUT_MULTI: priceTerm('GP3_TPUT_MULTI', 'MBPS-Mo', '0.1600000000'),
    },
    Reserved: {},
  },
};

function priceTerm(sku: string, unit: string, usd: string) {
  return {
    [`${sku}.TERM`]: {
      priceDimensions: {
        [`${sku}.TERM.DIM`]: {
          unit,
          pricePerUnit: { USD: usd },
        },
      },
    },
  };
}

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

describe('getStoragePricing gp3 rates', () => {
  it('parses the Single-AZ gp3 IOPS rate (groupDescription-only SKU)', async () => {
    mockFetchOnce(RDS_FIXTURE);
    // Unique region per test to avoid the module-level 24h cache.
    const rates = await getStoragePricing(
      'gp3-single',
      'gp3',
      'SQL Server',
      'Single-AZ',
    );
    expect(rates?.storagePerGBMonth).toBe(0.115);
    expect(rates?.iopsPerIOPSMonth).toBe(0.02);
    expect(rates?.throughputPerMiBpsMonth).toBe(0.08);
  });

  it('parses the Multi-AZ gp3 IOPS rate (explicit General Purpose-GP3 volumeType)', async () => {
    mockFetchOnce(RDS_FIXTURE);
    const rates = await getStoragePricing(
      'gp3-multi',
      'gp3',
      'SQL Server',
      'Multi-AZ',
    );
    expect(rates?.storagePerGBMonth).toBe(0.23);
    // Regression guard: this was undefined before the parser learned to map
    // the "Provisioned IOPS" family's 'General Purpose-GP3' volumeType to gp3,
    // silently dropping the additional-IOPS charge on Multi-AZ estimates.
    expect(rates?.iopsPerIOPSMonth).toBe(0.04);
    expect(rates?.throughputPerMiBpsMonth).toBe(0.16);
  });
});
