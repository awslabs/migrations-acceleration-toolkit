/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
/**
 * Unit tests for the BYOM cost model in rds-client.
 *
 * On RDS BYOM the instance hour is compute-only and AWS bills the Windows OS
 * license separately — but NOT the SQL Server license, which the customer
 * supplies under Software Assurance / License Mobility. Verified live in
 * ap-southeast-2: `AmazonRDSOCPULicenseFees` publishes
 * `Windows | Enterprise - BYOM` and `Windows | Standard - BYOM` at
 * $0.046/vCPU-hour with no matching `SQLServer | *-BYOM` rate, while the BYOM
 * compute rate equals the License Included unbundled rate.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const getOcpuLicenseRates = vi.fn();
const getPricingMap = vi.fn();
const getStoragePricing = vi.fn();
const getSavingsPlanRateForInstance = vi.fn(async () => undefined);

vi.mock('./pricing-client', () => ({
  BYOM_OCPU_LICENSE_EDITIONS: {
    Enterprise: 'Enterprise - BYOM',
    Standard: 'Standard - BYOM',
  },
  DEVELOPER_PRICING_EDITIONS: {
    legacy: 'Developer',
    ee: 'Enterprise Developer',
    se: 'Standard Developer',
  },
  getOcpuLicenseRates: (...args: unknown[]) => getOcpuLicenseRates(...args),
  getPricingMap: (...args: unknown[]) => getPricingMap(...args),
  getStoragePricing: (...args: unknown[]) => getStoragePricing(...args),
  getInstanceSpecsFromPricing: vi.fn(),
  getInstanceSpecsMapFromPricing: vi.fn(),
  getSqlServerInstanceClassesForEdition: vi.fn(),
}));

vi.mock('./saving-plan-client', () => ({
  getSavingsPlanRateForInstance: (...args: unknown[]) =>
    getSavingsPlanRateForInstance(...(args as [])),
  getSavingsPlanLoadError: vi.fn(async () => undefined),
}));

const { getInstancePricing } = await import('./rds-client.js');

/** An unbundled regular-RDS price row, BYOM or License Included. */
function row(overrides: Record<string, unknown>): Record<string, unknown> {
  return {
    instanceType: 'db.m7i.2xlarge',
    databaseEngine: 'SQL Server',
    databaseEdition: 'Enterprise',
    licenseModel: 'Bring your own media',
    engineMediaType: 'Customer-provided',
    deploymentOption: 'Single-AZ',
    unbundledLicensing: true,
    vcpu: 4,
    onDemandHourlyUSD: 0.988,
    reserved: [],
    ...overrides,
  };
}

function mapOf(entries: Record<string, unknown>[]): Map<string, unknown> {
  const map = new Map<string, unknown>();
  entries.forEach((e, i) => map.set(`SKU_${i}`, e));
  return map;
}

/** Live ap-southeast-2 rates: Windows under the BYOM edition, no SQL Server. */
function ocpuRates() {
  getOcpuLicenseRates.mockImplementation(
    async (_region: string, edition: string) => {
      if (edition === 'Enterprise - BYOM' || edition === 'Standard - BYOM') {
        return { windowsPerVCpuHourUSD: 0.046 };
      }
      if (edition === 'Enterprise') {
        return {
          windowsPerVCpuHourUSD: 0.046,
          sqlServerPerVCpuHourUSD: 0.375,
        };
      }
      // Web has no BYOM edition key, so a BYOM row for it falls back to this
      // plain key — which carries the License Included SQL Server rate.
      if (edition === 'Web') {
        return {
          windowsPerVCpuHourUSD: 0.046,
          sqlServerPerVCpuHourUSD: 0.1,
        };
      }
      return {};
    },
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  getStoragePricing.mockResolvedValue(undefined);
  getSavingsPlanRateForInstance.mockResolvedValue(undefined);
  ocpuRates();
});

describe('getInstancePricing — BYOM license fee', () => {
  it('bills the Windows OS license and no SQL Server license', async () => {
    getPricingMap.mockResolvedValue(mapOf([row({})]));

    const result = await getInstancePricing(
      'ap-southeast-2',
      'db.m7i.2xlarge',
      'sqlserver-ee',
      'Bring your own media',
      undefined,
      'Single-AZ',
    );

    expect(getOcpuLicenseRates).toHaveBeenCalledWith(
      'ap-southeast-2',
      'Enterprise - BYOM',
    );
    expect(result?.licensePricing).toBeDefined();
    expect(result!.licensePricing!.windowsHourlyUSD).toBeCloseTo(0.046 * 4, 6);
    expect(result!.licensePricing!.sqlServerHourlyUSD).toBe(0);
    // No SQL Server rate → no 4-vCPU licensing floor to report either.
    expect(result!.licensePricing!.sqlServerBillableVCpu).toBe(0);
    expect(result!.licensePricing!.totalHourlyUSD).toBeCloseTo(0.046 * 4, 6);
  });

  it('saves exactly the SQL Server fee against License Included', async () => {
    const byomRow = row({});
    const liRow = row({ licenseModel: 'License included' });

    getPricingMap.mockResolvedValue(mapOf([byomRow]));
    const byom = await getInstancePricing(
      'ap-southeast-2',
      'db.m7i.2xlarge',
      'sqlserver-ee',
      'Bring your own media',
      undefined,
      'Single-AZ',
    );

    getPricingMap.mockResolvedValue(mapOf([liRow]));
    const li = await getInstancePricing(
      'ap-southeast-2',
      'db.m7i.2xlarge',
      'sqlserver-ee',
      'License included',
      undefined,
      'Single-AZ',
    );

    // Compute is identical; the delta is the SQL Server license alone.
    expect(byom!.onDemandHourlyUSD).toBe(li!.onDemandHourlyUSD);
    const delta =
      li!.licensePricing!.totalHourlyUSD - byom!.licensePricing!.totalHourlyUSD;
    expect(delta).toBeCloseTo(0.375 * 4, 6);
  });

  it('doubles the Windows license for Multi-AZ', async () => {
    getPricingMap.mockResolvedValue(
      mapOf([row({}), row({ deploymentOption: 'Multi-AZ' })]),
    );

    const result = await getInstancePricing(
      'ap-southeast-2',
      'db.m7i.2xlarge',
      'sqlserver-ee',
      'Bring your own media',
      undefined,
      'Multi-AZ',
    );

    expect(result!.licensePricing!.windowsBillableVCpu).toBe(8);
    expect(result!.licensePricing!.windowsHourlyUSD).toBeCloseTo(0.046 * 8, 6);
    expect(result!.licensePricing!.sqlServerHourlyUSD).toBe(0);
  });

  it('is Savings Plan eligible (compute only, license undiscounted)', async () => {
    getPricingMap.mockResolvedValue(mapOf([row({})]));
    getSavingsPlanRateForInstance.mockResolvedValue({ rateHourlyUSD: 0.7 });

    const result = await getInstancePricing(
      'ap-southeast-2',
      'db.m7i.2xlarge',
      'sqlserver-ee',
      'Bring your own media',
      undefined,
      'Single-AZ',
    );

    expect(result?.savingsPlanEligible).toBe(true);
    expect(result?.savingsPlanHourlyUSD).toBeCloseTo(0.7, 6);
    // The separately billed license is not touched by the plan.
    expect(result!.licensePricing!.totalHourlyUSD).toBeCloseTo(0.046 * 4, 6);
  });

  it('adds no license fee for a bundled BYOM row', async () => {
    getPricingMap.mockResolvedValue(
      mapOf([row({ unbundledLicensing: false, vcpu: undefined })]),
    );

    const result = await getInstancePricing(
      'ap-southeast-2',
      'db.m7i.2xlarge',
      'sqlserver-ee',
      'Bring your own media',
      undefined,
      'Single-AZ',
    );

    expect(result?.licensePricing).toBeUndefined();
  });
  it('bills no SQL Server license for a BYOM edition with no BYOM rate key', async () => {
    // `BYOM_OCPU_LICENSE_EDITIONS` maps Enterprise and Standard only, and the
    // lookup fell back to the plain edition key for anything else — which holds
    // the *License Included* rates. A BYOM row for Web (or Express, or anything
    // unexpected in the dataset) therefore gained a SQL Server fee, with the
    // 4-vCPU minimum, on top of a licence the customer supplies themselves.
    getPricingMap.mockResolvedValue(
      mapOf([row({ databaseEdition: 'Web', instanceType: 'db.m7i.xlarge' })]),
    );

    const result = await getInstancePricing(
      'ap-southeast-2',
      'db.m7i.xlarge',
      'sqlserver-web',
      'Bring your own media',
      undefined,
      'Single-AZ',
    );

    // Windows is still billed — under BYOM the customer brings the SQL Server
    // licence, not the operating system.
    expect(result?.licensePricing?.windowsPerVCpuHourUSD).toBe(0.046);
    expect(result?.licensePricing?.windowsHourlyUSD).toBeCloseTo(0.046 * 4, 6);
    // …and nothing for SQL Server, despite the fallback key publishing a rate.
    expect(result?.licensePricing?.sqlServerPerVCpuHourUSD).toBe(0);
    expect(result?.licensePricing?.sqlServerHourlyUSD).toBe(0);
    expect(result?.licensePricing?.sqlServerBillableVCpu).toBe(0);
    expect(result?.licensePricing?.totalHourlyUSD).toBeCloseTo(0.046 * 4, 6);
  });
});

describe('getInstancePricing — SKU selection', () => {
  it('prefers the row carrying unbundledLicensing over the bare duplicate', async () => {
    // AWS publishes two rows per (class, edition, licenseModel, deployment) at
    // the same price: one with unbundledLicensing + vcpu, one with neither.
    // Picking the bare row would silently drop the license fee.
    getPricingMap.mockResolvedValue(
      mapOf([row({ unbundledLicensing: undefined, vcpu: undefined }), row({})]),
    );

    const result = await getInstancePricing(
      'ap-southeast-2',
      'db.m7i.2xlarge',
      'sqlserver-ee',
      'Bring your own media',
      undefined,
      'Single-AZ',
    );

    expect(result?.unbundledLicensing).toBe(true);
    expect(result?.licensePricing).toBeDefined();
  });

  it('never prices an Enterprise BYOM recommendation from a Developer row', async () => {
    // Both editions share licenseModel 'Bring your own media', so matching on
    // the license model alone would let the (cheaper, compute-only) Developer
    // SKU represent an Enterprise recommendation.
    getPricingMap.mockResolvedValue(
      mapOf([
        row({
          databaseEdition: 'Enterprise Developer',
          onDemandHourlyUSD: 0.1,
        }),
      ]),
    );

    const result = await getInstancePricing(
      'ap-southeast-2',
      'db.m7i.2xlarge',
      'sqlserver-ee',
      'Bring your own media',
      undefined,
      'Single-AZ',
    );

    expect(result).toBeUndefined();
  });
});
