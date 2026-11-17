/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
/**
 * Unit tests for computeLicensePricing — the unbundled SQL Server license-fee
 * arithmetic in rds-client.
 *
 * Verifies the Windows-OS-on-actual-vCPU vs SQL-Server-4-core-floor split, the
 * Multi-AZ multiplier (which doubles the Windows OS license but NOT the SQL
 * Server license), and the graceful-degradation cases that return undefined.
 *
 * The only external input, getOcpuLicenseRates (from pricing-client), is mocked
 * so no network/pricing dataset is touched.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const getOcpuLicenseRates = vi.fn();
const getPricingMap = vi.fn();
const getStoragePricing = vi.fn();

// Mock the whole pricing-client module; rds-client only needs these named
// exports resolvable at import time.
vi.mock('./pricing-client', () => ({
  getOcpuLicenseRates: (...args: unknown[]) => getOcpuLicenseRates(...args),
  getPricingMap: (...args: unknown[]) => getPricingMap(...args),
  getStoragePricing: (...args: unknown[]) => getStoragePricing(...args),
  getInstanceSpecsFromPricing: vi.fn(),
  getInstanceSpecsMapFromPricing: vi.fn(),
}));

import { computeLicensePricing, getInstancePricing } from './rds-client.js';

beforeEach(() => {
  getOcpuLicenseRates.mockReset();
  getPricingMap.mockReset();
  getStoragePricing.mockReset();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('computeLicensePricing', () => {
  it('splits Windows (actual vCPU) and SQL Server (4-core floor) for a small Single-AZ instance', async () => {
    getOcpuLicenseRates.mockResolvedValue({
      windowsPerVCpuHourUSD: 0.02,
      sqlServerPerVCpuHourUSD: 0.15,
    });

    // 2 vCPU instance, Single-AZ (multiplier 1).
    const result = await computeLicensePricing('us-east-1', 'Standard', 2, 1);

    expect(result).toBeDefined();
    // Windows: billed on actual vCPU (2).
    expect(result!.windowsBillableVCpu).toBe(2);
    expect(result!.windowsHourlyUSD).toBeCloseTo(0.02 * 2, 6);
    // SQL Server: floored at 4 cores even though the instance has 2 vCPU.
    expect(result!.sqlServerBillableVCpu).toBe(4);
    expect(result!.sqlServerHourlyUSD).toBeCloseTo(0.15 * 4, 6);
    expect(result!.totalHourlyUSD).toBeCloseTo(0.02 * 2 + 0.15 * 4, 6);
    expect(result!.windowsPerVCpuHourUSD).toBe(0.02);
    expect(result!.sqlServerPerVCpuHourUSD).toBe(0.15);
  });

  it('bills Windows and SQL Server on actual vCPU when above the 4-core floor', async () => {
    getOcpuLicenseRates.mockResolvedValue({
      windowsPerVCpuHourUSD: 0.02,
      sqlServerPerVCpuHourUSD: 0.15,
    });

    // 16 vCPU instance is above the SQL Server floor, so both use 16.
    const result = await computeLicensePricing('us-east-1', 'Standard', 16, 1);

    expect(result!.windowsBillableVCpu).toBe(16);
    expect(result!.sqlServerBillableVCpu).toBe(16);
    expect(result!.totalHourlyUSD).toBeCloseTo((0.02 + 0.15) * 16, 6);
  });

  it('doubles the Windows OS license for Multi-AZ but keeps SQL Server at the single-instance floor', async () => {
    getOcpuLicenseRates.mockResolvedValue({
      windowsPerVCpuHourUSD: 0.02,
      sqlServerPerVCpuHourUSD: 0.15,
    });

    // 2 vCPU, Multi-AZ (multiplier 2).
    const result = await computeLicensePricing('us-east-1', 'Standard', 2, 2);

    // Windows scales with the deployment multiplier: 2 vCPU × 2 = 4.
    expect(result!.windowsBillableVCpu).toBe(4);
    expect(result!.windowsHourlyUSD).toBeCloseTo(0.02 * 4, 6);
    // SQL Server stays floored at 4 (NOT multiplied by the Multi-AZ factor).
    expect(result!.sqlServerBillableVCpu).toBe(4);
    expect(result!.sqlServerHourlyUSD).toBeCloseTo(0.15 * 4, 6);
  });

  it('scales the Windows license by the multiplier on a large Multi-AZ instance', async () => {
    getOcpuLicenseRates.mockResolvedValue({
      windowsPerVCpuHourUSD: 0.02,
      sqlServerPerVCpuHourUSD: 0.15,
    });

    // 16 vCPU, Multi-AZ: Windows = 32, SQL Server = 16 (above floor, not doubled).
    const result = await computeLicensePricing('us-east-1', 'Standard', 16, 2);

    expect(result!.windowsBillableVCpu).toBe(32);
    expect(result!.sqlServerBillableVCpu).toBe(16);
    expect(result!.totalHourlyUSD).toBeCloseTo(0.02 * 32 + 0.15 * 16, 6);
  });

  it('handles editions with no SQL Server rate (e.g. developer) using only the Windows charge', async () => {
    getOcpuLicenseRates.mockResolvedValue({
      windowsPerVCpuHourUSD: 0.02,
      sqlServerPerVCpuHourUSD: undefined,
    });

    const result = await computeLicensePricing('us-east-1', 'Developer', 4, 1);

    expect(result).toBeDefined();
    expect(result!.sqlServerPerVCpuHourUSD).toBe(0);
    expect(result!.sqlServerHourlyUSD).toBe(0);
    expect(result!.windowsHourlyUSD).toBeCloseTo(0.02 * 4, 6);
    expect(result!.totalHourlyUSD).toBeCloseTo(0.02 * 4, 6);
  });

  describe('graceful degradation (returns undefined)', () => {
    it('returns undefined when vCPU is undefined', async () => {
      const result = await computeLicensePricing(
        'us-east-1',
        'Standard',
        undefined,
        1,
      );
      expect(result).toBeUndefined();
      // No rate lookup needed when there is no vCPU to bill.
      expect(getOcpuLicenseRates).not.toHaveBeenCalled();
    });

    it('returns undefined when vCPU is zero or negative', async () => {
      expect(
        await computeLicensePricing('us-east-1', 'Standard', 0, 1),
      ).toBeUndefined();
      expect(
        await computeLicensePricing('us-east-1', 'Standard', -2, 1),
      ).toBeUndefined();
    });

    it('returns undefined when both license rates are missing', async () => {
      getOcpuLicenseRates.mockResolvedValue({
        windowsPerVCpuHourUSD: undefined,
        sqlServerPerVCpuHourUSD: undefined,
      });
      const result = await computeLicensePricing('us-east-1', 'Standard', 4, 1);
      expect(result).toBeUndefined();
    });

    it('returns undefined when the rates object is empty', async () => {
      getOcpuLicenseRates.mockResolvedValue({});
      const result = await computeLicensePricing('us-east-1', 'Standard', 4, 1);
      expect(result).toBeUndefined();
    });
  });
});

// ─── getInstancePricing — pricing assembly / wiring ─────────────────────────

/**
 * Build a pricing-map entry (subset of the internal RdsInstancePrice shape)
 * with the fields getInstancePricing reads.
 */
function priceEntry(
  overrides: Record<string, unknown>,
): Record<string, unknown> {
  return {
    instanceType: 'db.r8i.large',
    databaseEngine: 'SQL Server',
    databaseEdition: 'Standard',
    licenseModel: 'License included',
    deploymentOption: 'Single-AZ',
    unbundledLicensing: false,
    vcpu: 2,
    onDemandHourlyUSD: 1,
    reserved: [],
    ...overrides,
  };
}

/** Wrap a list of entries in a Map keyed by sku, as getPricingMap returns. */
function pricingMapOf(
  entries: Record<string, unknown>[],
): Map<string, unknown> {
  const map = new Map<string, unknown>();
  entries.forEach((e, i) => map.set(`SKU_${i}`, e));
  return map;
}

describe('getInstancePricing', () => {
  it('returns undefined when the pricing map is unavailable', async () => {
    getPricingMap.mockResolvedValue(undefined);
    const result = await getInstancePricing(
      'us-east-1',
      'db.r8i.large',
      'sqlserver-se',
      'License included',
    );
    expect(result).toBeUndefined();
  });

  it('returns undefined when no SKU matches the instance/engine/license', async () => {
    getPricingMap.mockResolvedValue(pricingMapOf([priceEntry({})]));
    const result = await getInstancePricing(
      'us-east-1',
      'db.r8i.large',
      'sqlserver-se',
      'Bring your own license', // fixture is 'License included' → no match
    );
    expect(result).toBeUndefined();
  });

  it('passes through the on-demand rate for a Single-AZ instance', async () => {
    getPricingMap.mockResolvedValue(
      pricingMapOf([priceEntry({ onDemandHourlyUSD: 1.5 })]),
    );
    const result = await getInstancePricing(
      'us-east-1',
      'db.r8i.large',
      'sqlserver-se',
      'License included',
      undefined,
      'Single-AZ',
    );
    expect(result?.onDemandHourlyUSD).toBe(1.5);
  });

  it('doubles the on-demand and reserved rates for Multi-AZ', async () => {
    getPricingMap.mockResolvedValue(
      pricingMapOf([
        priceEntry({
          onDemandHourlyUSD: 1.5,
          reserved: [
            {
              leaseContractLength: '1yr',
              purchaseOption: 'All Upfront',
              upfrontUSD: 6000,
              hourlyUSD: 0,
            },
            {
              leaseContractLength: '3yr',
              purchaseOption: 'Partial Upfront',
              upfrontUSD: 9000,
              hourlyUSD: 0.5,
            },
          ],
        }),
      ]),
    );
    const result = await getInstancePricing(
      'us-east-1',
      'db.r8i.large',
      'sqlserver-se',
      'License included',
      undefined,
      'Multi-AZ',
    );
    // Compute and reserved figures reflect 2 instances.
    expect(result?.onDemandHourlyUSD).toBe(3);
    expect(result?.ri1yrFullUpfront?.upfrontUSD).toBe(12000);
    expect(result?.ri3yrPartialUpfront?.upfrontUSD).toBe(18000);
    expect(result?.ri3yrPartialUpfront?.hourlyUSD).toBe(1);
  });

  it('extracts each reserved term by lease length + purchase option', async () => {
    getPricingMap.mockResolvedValue(
      pricingMapOf([
        priceEntry({
          reserved: [
            {
              leaseContractLength: '1yr',
              purchaseOption: 'All Upfront',
              upfrontUSD: 6000,
              hourlyUSD: 0,
            },
            {
              leaseContractLength: '3yr',
              purchaseOption: 'All Upfront',
              upfrontUSD: 15000,
              hourlyUSD: 0,
            },
            {
              leaseContractLength: '3yr',
              purchaseOption: 'Partial Upfront',
              upfrontUSD: 9000,
              hourlyUSD: 0.5,
            },
          ],
        }),
      ]),
    );
    const result = await getInstancePricing(
      'us-east-1',
      'db.r8i.large',
      'sqlserver-se',
      'License included',
    );
    expect(result?.ri1yrFullUpfront?.upfrontUSD).toBe(6000);
    expect(result?.ri3yrFullUpfront?.upfrontUSD).toBe(15000);
    expect(result?.ri3yrPartialUpfront?.upfrontUSD).toBe(9000);
  });

  it('attaches licensePricing for an unbundled, license-included SQL Server instance', async () => {
    getPricingMap.mockResolvedValue(
      pricingMapOf([priceEntry({ unbundledLicensing: true, vcpu: 2 })]),
    );
    getOcpuLicenseRates.mockResolvedValue({
      windowsPerVCpuHourUSD: 0.02,
      sqlServerPerVCpuHourUSD: 0.15,
    });
    const result = await getInstancePricing(
      'us-east-1',
      'db.r8i.large',
      'sqlserver-se',
      'License included',
    );
    expect(result?.unbundledLicensing).toBe(true);
    expect(result?.licensePricing).toBeDefined();
    // 4-core floor applies to the SQL Server portion for a 2-vCPU instance.
    expect(result?.licensePricing?.sqlServerBillableVCpu).toBe(4);
    expect(result?.licensePricing?.windowsBillableVCpu).toBe(2);
  });

  it('does NOT attach licensePricing for a bundled SQL Server instance', async () => {
    getPricingMap.mockResolvedValue(
      pricingMapOf([priceEntry({ unbundledLicensing: false })]),
    );
    const result = await getInstancePricing(
      'us-east-1',
      'db.r5.large',
      'sqlserver-se',
      'License included',
    );
    expect(result?.licensePricing).toBeUndefined();
    expect(getOcpuLicenseRates).not.toHaveBeenCalled();
  });

  it('does NOT attach licensePricing for an unbundled Oracle instance', async () => {
    getPricingMap.mockResolvedValue(
      pricingMapOf([
        priceEntry({
          databaseEngine: 'Oracle',
          databaseEdition: 'Enterprise',
          licenseModel: 'Bring your own license',
          unbundledLicensing: true,
        }),
      ]),
    );
    const result = await getInstancePricing(
      'us-east-1',
      'db.r8i.large',
      'oracle-ee',
      'Bring your own license',
    );
    expect(result?.licensePricing).toBeUndefined();
    expect(getOcpuLicenseRates).not.toHaveBeenCalled();
  });

  it('prefers the Single-AZ SKU for the requested SQL Server edition', async () => {
    // Two SKUs for the same class/engine/license: a Multi-AZ one first, then
    // the Single-AZ one. The Single-AZ SKU should be chosen as the base item
    // (the Multi-AZ multiplier is applied manually from deploymentOption).
    getPricingMap.mockResolvedValue(
      pricingMapOf([
        priceEntry({
          deploymentOption: 'Multi-AZ',
          onDemandHourlyUSD: 99,
        }),
        priceEntry({
          deploymentOption: 'Single-AZ',
          onDemandHourlyUSD: 1,
        }),
      ]),
    );
    const result = await getInstancePricing(
      'us-east-1',
      'db.r8i.large',
      'sqlserver-se',
      'License included',
      undefined,
      'Single-AZ',
    );
    // Picks the Single-AZ base item (rate 1), not the Multi-AZ SKU (rate 99).
    expect(result?.onDemandHourlyUSD).toBe(1);
  });

  // ─── UnusedBox vs InstanceUsage SKU selection ─────────────────────────────
  //
  // AWS publishes an `UnusedBox:<size>` SKU beside the `InstanceUsage:<size>`
  // one for most classes, matching on every attribute selected by above. It is
  // the unused-reserved-capacity rate, and it carries the SAME hourly price but
  // NOT the `unbundledLicensing` attribute — so choosing it makes an unbundled
  // SQL Server instance look bundled, dropping the separately billed
  // Windows + SQL Server license from every scenario and omitting the Savings
  // Plan one, while the compute figure still looks correct. Offer-file order
  // decided which won, so `db.r7i.xlarge` was costed correctly and
  // `db.r7i.2xlarge` was under-reported by the whole license fee.

  // The region prefix is exercised as well as the bare us-east-1 form: outside
  // us-east-1 every usagetype is prefixed (`APS2-UnusedBox:…`), and CI's own
  // instance is ap-southeast-2, so a matcher that only handled the bare form
  // would pass every us-east-1 test and still do nothing where it mattered.
  it.each([
    ['UnusedBox first, us-east-1', true, '', 'us-east-1'],
    ['InstanceUsage first, us-east-1', false, '', 'us-east-1'],
    ['UnusedBox first, ap-southeast-2', true, 'APS2-', 'ap-southeast-2'],
    ['InstanceUsage first, ap-southeast-2', false, 'APS2-', 'ap-southeast-2'],
  ])(
    'prefers the InstanceUsage SKU over UnusedBox regardless of order (%s)',
    async (_label, unusedFirst, prefix, region) => {
      const unusedBox = priceEntry({
        usagetype: `${prefix}UnusedBox:db.r8i.lg`,
        // The attribute AWS omits on this row — the whole point.
        unbundledLicensing: undefined,
        vcpu: 2,
      });
      const instanceUsage = priceEntry({
        usagetype: `${prefix}InstanceUsage:db.r8i.lg`,
        unbundledLicensing: true,
        vcpu: 2,
      });
      getPricingMap.mockResolvedValue(
        pricingMapOf(
          unusedFirst ? [unusedBox, instanceUsage] : [instanceUsage, unusedBox],
        ),
      );
      getOcpuLicenseRates.mockResolvedValue({
        windowsPerVCpuHourUSD: 0.02,
        sqlServerPerVCpuHourUSD: 0.15,
      });

      // The region is a case parameter, matched to the usagetype prefix, so the
      // ap-southeast-2 cases stay honest if the matcher is ever reworked to
      // derive the expected prefix from the requested region. (It does not
      // today — it tolerates any `<PREFIX>-` — but a region-aware matcher would
      // otherwise pass these cases for the wrong reason.)
      const result = await getInstancePricing(
        region,
        'db.r8i.large',
        'sqlserver-se',
        'License included',
      );

      // The running-instance row won, so the instance reads as unbundled and
      // the license is costed and the Savings Plan stays in scope.
      expect(result?.unbundledLicensing).toBe(true);
      expect(result?.licensePricing).toBeDefined();
      expect(result?.savingsPlanEligible).toBe(true);
      expect(getOcpuLicenseRates).toHaveBeenCalledWith(region, 'Standard');
    },
  );

  it('keeps the Single-AZ/edition preference ABOVE the running-vs-unused one', async () => {
    // The running/unused preference is applied per level, not by filtering the
    // unused rows out first. Filtering first ranks "any running row" above "the
    // Single-AZ row for the right edition", so this shape — Single-AZ+edition
    // available only as UnusedBox, alongside a running Multi-AZ row — would be
    // priced from the Multi-AZ row, which the manual deployment multiplier then
    // doubles.
    getPricingMap.mockResolvedValue(
      pricingMapOf([
        priceEntry({
          usagetype: 'Multi-AZUsage:db.r8i.lg',
          deploymentOption: 'Multi-AZ',
          onDemandHourlyUSD: 99,
        }),
        priceEntry({
          usagetype: 'UnusedBox:db.r8i.lg',
          deploymentOption: 'Single-AZ',
          onDemandHourlyUSD: 1,
        }),
      ]),
    );
    const result = await getInstancePricing(
      'us-east-1',
      'db.r8i.large',
      'sqlserver-se',
      'License included',
      undefined,
      'Single-AZ',
    );
    // The Single-AZ UnusedBox row (1), not the running Multi-AZ one (99).
    expect(result?.onDemandHourlyUSD).toBe(1);
  });

  it('still prices a class that publishes ONLY an UnusedBox SKU', async () => {
    // Some classes have no other row at all (SQL Server "Bring your own media"
    // Single-AZ). Excluding UnusedBox outright would leave them with no price,
    // so it stays a last resort.
    getPricingMap.mockResolvedValue(
      pricingMapOf([
        priceEntry({
          usagetype: 'UnusedBox:db.r8i.lg',
          licenseModel: 'Bring your own media',
          unbundledLicensing: undefined,
          onDemandHourlyUSD: 2.5,
        }),
      ]),
    );
    const result = await getInstancePricing(
      'us-east-1',
      'db.r8i.large',
      'sqlserver-se',
      'Bring your own media',
    );
    expect(result?.onDemandHourlyUSD).toBe(2.5);
  });

  it('looks up and attaches storage pricing when a storage type is given', async () => {
    getPricingMap.mockResolvedValue(pricingMapOf([priceEntry({})]));
    getStoragePricing.mockResolvedValue({
      storagePerGBMonth: 0.115,
      iopsPerIOPSMonth: 0.02,
    });
    const result = await getInstancePricing(
      'us-east-1',
      'db.r8i.large',
      'sqlserver-se',
      'License included',
      'gp3',
      'Single-AZ',
    );
    expect(getStoragePricing).toHaveBeenCalledWith(
      'us-east-1',
      'gp3',
      'SQL Server',
      'Single-AZ',
    );
    expect(result?.storagePricing?.storagePerGBMonth).toBe(0.115);
  });

  // ─── RDS Custom SKU selection (deploymentModel: "Custom") ─────────────────
  //
  // RDS Custom SKUs carry licenseModel "NA" and a distinct, materially
  // different price, so they must be selected by deploymentModel +
  // engineMediaType (via the customMediaType arg), never by licenseModel.

  it('selects the AWS-provided Custom SKU for a License-Included custom engine', async () => {
    getPricingMap.mockResolvedValue(
      pricingMapOf([
        // Regular License-Included SKU (cheaper) — must NOT be chosen.
        priceEntry({
          databaseEdition: 'Enterprise',
          licenseModel: 'License included',
          onDemandHourlyUSD: 10.004,
        }),
        // RDS Custom, AWS-provided (License Included).
        priceEntry({
          databaseEdition: 'Enterprise',
          licenseModel: 'NA',
          deploymentModel: 'Custom',
          engineMediaType: 'AWS-provided',
          onDemandHourlyUSD: 12.9088,
        }),
        // RDS Custom, Customer-provided (BYOM) — must NOT be chosen.
        priceEntry({
          databaseEdition: 'Enterprise',
          licenseModel: 'NA',
          deploymentModel: 'Custom',
          engineMediaType: 'Customer-provided',
          onDemandHourlyUSD: 2.976,
        }),
      ]),
    );
    const result = await getInstancePricing(
      'us-east-1',
      'db.r8i.large',
      'custom-sqlserver-ee',
      'License included',
      undefined,
      'Single-AZ',
      'AWS-provided',
    );
    expect(result?.onDemandHourlyUSD).toBe(12.9088);
  });

  it('selects the Customer-provided Custom SKU for a BYOM custom engine', async () => {
    getPricingMap.mockResolvedValue(
      pricingMapOf([
        priceEntry({
          databaseEdition: 'Enterprise',
          licenseModel: 'NA',
          deploymentModel: 'Custom',
          engineMediaType: 'AWS-provided',
          onDemandHourlyUSD: 12.9088,
        }),
        priceEntry({
          databaseEdition: 'Enterprise',
          licenseModel: 'NA',
          deploymentModel: 'Custom',
          engineMediaType: 'Customer-provided',
          onDemandHourlyUSD: 2.976,
        }),
      ]),
    );
    const result = await getInstancePricing(
      'us-east-1',
      'db.r8i.large',
      'custom-sqlserver-ee',
      'Bring your own media',
      undefined,
      'Single-AZ',
      'Customer-provided',
    );
    expect(result?.onDemandHourlyUSD).toBe(2.976);
  });

  it('returns undefined when only a regular SKU exists for a custom engine', async () => {
    // Custom media requested but the dataset has no Custom SKU — must not fall
    // back to the (differently-priced) regular SKU.
    getPricingMap.mockResolvedValue(
      pricingMapOf([
        priceEntry({
          databaseEdition: 'Enterprise',
          licenseModel: 'License included',
          onDemandHourlyUSD: 10.004,
        }),
      ]),
    );
    const result = await getInstancePricing(
      'us-east-1',
      'db.r8i.large',
      'custom-sqlserver-ee',
      'License included',
      undefined,
      'Single-AZ',
      'AWS-provided',
    );
    expect(result).toBeUndefined();
  });

  it('excludes Custom SKUs when pricing a regular (non-custom) engine', async () => {
    // A regular engine lookup must never match a Custom SKU even though it
    // shares the instance class and engine.
    getPricingMap.mockResolvedValue(
      pricingMapOf([
        priceEntry({
          databaseEdition: 'Enterprise',
          licenseModel: 'License included',
          onDemandHourlyUSD: 10.004,
        }),
        priceEntry({
          databaseEdition: 'Enterprise',
          licenseModel: 'NA',
          deploymentModel: 'Custom',
          engineMediaType: 'AWS-provided',
          onDemandHourlyUSD: 12.9088,
        }),
      ]),
    );
    const result = await getInstancePricing(
      'us-east-1',
      'db.r8i.large',
      'sqlserver-ee',
      'License included',
      undefined,
      'Single-AZ',
    );
    expect(result?.onDemandHourlyUSD).toBe(10.004);
  });
});
