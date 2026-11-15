/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
/**
 * Unit tests for the Developer Edition pricing path in getInstancePricing.
 *
 * A Developer Edition source is sized on the sqlserver-se orderable-options
 * pool, but must be priced from the compute-only Developer SKUs
 * (databaseEdition 'Developer', licenseModel 'NA') — which carry no separate
 * SQL Server license charge — rather than the Standard License-included SKUs
 * the engine string would otherwise resolve to.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';

import { getInstancePricing } from '../rds-client';

// One instance class (db.m6i.xlarge) priced three ways in the dataset: Standard
// License-included ($1.224), Developer/NA compute-only ($0.60), and a Standard
// BYOM row that must never be selected here. Mirrors the real AWS pricing
// dataset shape verified against the live us-east-1 offer.
const RDS_FIXTURE = {
  formatVersion: 'v1.0',
  products: {
    STD_LI: {
      sku: 'STD_LI',
      productFamily: 'Database Instance',
      attributes: {
        instanceType: 'db.m6i.xlarge',
        regionCode: 'dev-pricing',
        databaseEngine: 'SQL Server',
        databaseEdition: 'Standard',
        licenseModel: 'License included',
        deploymentOption: 'Single-AZ',
        vcpu: '4',
        memory: '32 GiB',
      },
    },
    DEV_NA: {
      sku: 'DEV_NA',
      productFamily: 'Database Instance',
      attributes: {
        instanceType: 'db.m6i.xlarge',
        regionCode: 'dev-pricing',
        databaseEngine: 'SQL Server',
        databaseEdition: 'Developer',
        licenseModel: 'NA',
        deploymentModel: 'Custom',
        engineMediaType: 'Customer-provided',
        deploymentOption: 'Single-AZ',
        vcpu: '4',
        memory: '32 GiB',
      },
    },
  },
  terms: {
    OnDemand: {
      STD_LI: {
        'STD_LI.OFFER': {
          priceDimensions: {
            'STD_LI.OFFER.DIM': {
              unit: 'Hrs',
              pricePerUnit: { USD: '1.2240000000' },
            },
          },
        },
      },
      DEV_NA: {
        'DEV_NA.OFFER': {
          priceDimensions: {
            'DEV_NA.OFFER.DIM': {
              unit: 'Hrs',
              pricePerUnit: { USD: '0.6000000000' },
            },
          },
        },
      },
    },
    Reserved: {},
  },
};

function mockFetch(payload: unknown) {
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => ({ json: async () => payload })),
  );
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('getInstancePricing for Developer Edition', () => {
  it('prices a Developer source from the compute-only Developer/NA SKU', async () => {
    mockFetch(RDS_FIXTURE);
    const pricing = await getInstancePricing(
      'dev-pricing',
      'db.m6i.xlarge',
      'sqlserver-se',
      'License included',
      undefined,
      'Single-AZ',
      undefined,
      'developer-edition',
    );

    expect(pricing).toBeDefined();
    // Developer/NA compute-only rate, not the Standard License-included $1.224.
    expect(pricing?.onDemandHourlyUSD).toBeCloseTo(0.6, 5);
    expect(pricing?.licenseModel).toBe('NA');
    // No separate SQL Server license fee is added for Developer Edition.
    expect(pricing?.licensePricing).toBeUndefined();
  });

  it('prices a Standard source from the Standard License-included SKU', async () => {
    mockFetch(RDS_FIXTURE);
    const pricing = await getInstancePricing(
      'dev-pricing',
      'db.m6i.xlarge',
      'sqlserver-se',
      'License included',
      undefined,
      'Single-AZ',
      undefined,
      'standard-edition',
    );

    expect(pricing).toBeDefined();
    expect(pricing?.onDemandHourlyUSD).toBeCloseTo(1.224, 5);
    expect(pricing?.licenseModel).toBe('License included');
  });

  it('doubles the Developer compute rate for Multi-AZ', async () => {
    mockFetch({
      ...RDS_FIXTURE,
      products: {
        DEV_NA_MAZ: {
          sku: 'DEV_NA_MAZ',
          productFamily: 'Database Instance',
          attributes: {
            instanceType: 'db.m6i.xlarge',
            regionCode: 'dev-pricing-maz',
            databaseEngine: 'SQL Server',
            databaseEdition: 'Developer',
            licenseModel: 'NA',
            deploymentModel: 'Custom',
            engineMediaType: 'Customer-provided',
            deploymentOption: 'Multi-AZ',
            vcpu: '4',
            memory: '32 GiB',
          },
        },
      },
      terms: {
        OnDemand: {
          DEV_NA_MAZ: {
            OFFER: {
              priceDimensions: {
                DIM: { unit: 'Hrs', pricePerUnit: { USD: '0.6000000000' } },
              },
            },
          },
        },
        Reserved: {},
      },
    });
    const pricing = await getInstancePricing(
      'dev-pricing-maz',
      'db.m6i.xlarge',
      'sqlserver-se',
      'License included',
      undefined,
      'Multi-AZ',
      undefined,
      'developer-edition',
    );
    expect(pricing?.onDemandHourlyUSD).toBeCloseTo(1.2, 5);
  });

  describe('2025 Developer editions (regular RDS, Bring your own media)', () => {
    // From 2025 AWS publishes Developer pricing as regular RDS SKUs under
    // 'Enterprise Developer' / 'Standard Developer' — no deploymentModel or
    // engineMediaType, and unbundledLicensing TRUE so the Windows OS licence is
    // billed separately. Mirrors the live us-east-1 dataset.
    const DEV_2025_FIXTURE = {
      formatVersion: 'v1.0',
      products: {
        STD_DEV: {
          sku: 'STD_DEV',
          productFamily: 'Database Instance',
          attributes: {
            instanceType: 'db.m7i.xlarge',
            regionCode: 'dev2025',
            databaseEngine: 'SQL Server',
            databaseEdition: 'Standard Developer',
            licenseModel: 'Bring your own media',
            deploymentOption: 'Single-AZ',
            unbundledLicensing: 'TRUE',
            vcpu: '4',
            memory: '16 GiB',
          },
        },
        STD_LI_2025: {
          sku: 'STD_LI_2025',
          productFamily: 'Database Instance',
          attributes: {
            instanceType: 'db.m7i.xlarge',
            regionCode: 'dev2025',
            databaseEngine: 'SQL Server',
            databaseEdition: 'Standard',
            licenseModel: 'License included',
            deploymentOption: 'Single-AZ',
            unbundledLicensing: 'TRUE',
            vcpu: '4',
            memory: '16 GiB',
          },
        },
      },
      terms: {
        OnDemand: {
          STD_DEV: {
            OFFER: {
              priceDimensions: {
                DIM: { unit: 'Hrs', pricePerUnit: { USD: '0.3560000000' } },
              },
            },
          },
          STD_LI_2025: {
            OFFER: {
              priceDimensions: {
                DIM: { unit: 'Hrs', pricePerUnit: { USD: '0.9000000000' } },
              },
            },
          },
        },
        Reserved: {},
      },
    };

    // AWS publishes a Windows rate for the Developer editions but no SQL Server
    // rate (the Developer licence is free).
    const OCPU_FIXTURE = {
      formatVersion: 'v1.0',
      products: {
        WIN_STD_DEV: {
          sku: 'WIN_STD_DEV',
          productFamily: 'Optimized License',
          attributes: {
            licenseType: 'Windows',
            databaseEdition: 'Standard Developer',
          },
        },
      },
      terms: {
        OnDemand: {
          WIN_STD_DEV: {
            OFFER: {
              priceDimensions: {
                DIM: {
                  unit: 'vCPU-Hour',
                  pricePerUnit: { USD: '0.0460000000' },
                },
              },
            },
          },
        },
      },
    };

    function mockBothDatasets() {
      vi.stubGlobal(
        'fetch',
        vi.fn(async (url: string) => ({
          json: async () =>
            url.includes('OCPULicenseFees') ? OCPU_FIXTURE : DEV_2025_FIXTURE,
        })),
      );
    }

    it('prices from the Standard Developer SKU, not the Standard License-included one', async () => {
      mockBothDatasets();
      const pricing = await getInstancePricing(
        'dev2025',
        'db.m7i.xlarge',
        'sqlserver-se',
        'License included',
        undefined,
        'Single-AZ',
        undefined,
        'developer-edition',
        'Standard Developer',
      );

      expect(pricing).toBeDefined();
      expect(pricing?.onDemandHourlyUSD).toBeCloseTo(0.356, 5);
      expect(pricing?.licenseModel).toBe('Bring your own media');
    });

    it('adds the separately-billed Windows OS licence and no SQL Server licence', async () => {
      mockBothDatasets();
      const pricing = await getInstancePricing(
        'dev2025',
        'db.m7i.xlarge',
        'sqlserver-se',
        'License included',
        undefined,
        'Single-AZ',
        undefined,
        'developer-edition',
        'Standard Developer',
      );

      const licence = pricing?.licensePricing;
      expect(licence).toBeDefined();
      // Windows is billed on actual vCPU; Developer carries no SQL Server fee.
      expect(licence?.windowsHourlyUSD).toBeCloseTo(0.046 * 4, 5);
      expect(licence?.sqlServerHourlyUSD).toBeCloseTo(0, 5);
      expect(licence?.totalHourlyUSD).toBeCloseTo(0.184, 5);
      // Omitting this would under-report the true $0.540/hr by 34%.
      expect(
        (pricing?.onDemandHourlyUSD ?? 0) + (licence?.totalHourlyUSD ?? 0),
      ).toBeCloseTo(0.54, 5);
    });
  });
});
