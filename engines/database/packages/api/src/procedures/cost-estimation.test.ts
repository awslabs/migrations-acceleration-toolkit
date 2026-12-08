/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
/**
 * Unit tests for computeInstanceCostEstimates — the yearly cost arithmetic
 * shared by both the Oracle and SQL Server assessment paths.
 *
 * Verifies the exact dollar figures for every pricing scenario (on-demand +
 * the four reserved-instance variants), the storage cost model (gp3 two-tier
 * baseline for Oracle vs single-tier for SQL Server, io2 provisioned IOPS),
 * the Multi-AZ handling, and the unbundled SQL Server license fee folded into
 * every scenario.
 */
import { describe, it, expect } from 'vitest';
import {
  computeInstanceCostEstimates,
  computeReadReplicaYearlyCost,
} from './assessment.js';
import type {
  ReadReplicaSizing,
  RdsInstanceSpec,
} from '../assessment-workflows/types';

// 730 hours/month × 12 months, matching HOURS_PER_YEAR in assessment.ts.
const HOURS_PER_YEAR = 730 * 12;
const MONTHS_PER_YEAR = 12;

/** Build a minimal RdsInstanceSpec with a pricing block for cost tests. */
function specWithPricing(
  pricing: NonNullable<RdsInstanceSpec['pricing']>,
): RdsInstanceSpec {
  return {
    instanceType: 'db.r5.large',
    vCPU: 2,
    memoryGiB: 16,
    storageOptions: [],
    pricing,
  };
}

describe('computeInstanceCostEstimates', () => {
  it('returns only the trail when there is no pricing data', () => {
    const spec: RdsInstanceSpec = {
      instanceType: 'db.r5.large',
      vCPU: 2,
      memoryGiB: 16,
      storageOptions: [],
      // no pricing
    };
    const result = computeInstanceCostEstimates(spec);
    expect(result.recPricingYearlyUSD).toBeUndefined();
    expect(result.recStorageYearlyUSD).toBeUndefined();
    expect(result.recLicenseYearlyUSD).toBeUndefined();
    expect(result.costEventTrail.join(' ')).toContain('No pricing data');
  });

  describe('compute-only scenarios (no storage, no license)', () => {
    const spec = specWithPricing({
      onDemandHourlyUSD: 1,
      licenseModel: 'Bring your own license',
      ri1yrFullUpfront: { upfrontUSD: 6000 },
      ri3yrFullUpfront: { upfrontUSD: 15000 },
      ri3yrPartialUpfront: { upfrontUSD: 9000, hourlyUSD: 0.5 },
    });

    it('computes the on-demand yearly cost as hourly × HOURS_PER_YEAR', () => {
      const r = computeInstanceCostEstimates(spec);
      expect(r.recPricingYearlyUSD).toBe(HOURS_PER_YEAR); // 1 × 8760
    });

    it('computes 1yr full upfront as the upfront amount (amortised over 1 year)', () => {
      const r = computeInstanceCostEstimates(spec);
      expect(r.recPricingRi1yrFullUpfrontYearlyUSD).toBe(6000);
    });

    it('computes 3yr full upfront as upfront / 3', () => {
      const r = computeInstanceCostEstimates(spec);
      expect(r.recPricingRi3yrFullUpfrontYearlyUSD).toBe(15000 / 3);
    });

    it('computes 3yr partial upfront (total) as upfront/3 + hourly × HOURS_PER_YEAR', () => {
      const r = computeInstanceCostEstimates(spec);
      expect(r.recPricingRi3yrPartialUpfrontYearlyUSD).toBe(
        9000 / 3 + 0.5 * HOURS_PER_YEAR,
      );
    });

    it('computes 3yr partial upfront (recurring only) as hourly × HOURS_PER_YEAR', () => {
      const r = computeInstanceCostEstimates(spec);
      expect(r.recPricingRi3yrPartialUpfrontRecurringYearlyUSD).toBe(
        0.5 * HOURS_PER_YEAR,
      );
    });

    it('omits RI scenarios that have no pricing term', () => {
      const r = computeInstanceCostEstimates(
        specWithPricing({
          onDemandHourlyUSD: 1,
          licenseModel: 'Bring your own license',
          // no reserved terms
        }),
      );
      expect(r.recPricingRi1yrFullUpfrontYearlyUSD).toBeUndefined();
      expect(r.recPricingRi3yrFullUpfrontYearlyUSD).toBeUndefined();
      expect(r.recPricingRi3yrPartialUpfrontYearlyUSD).toBeUndefined();
      expect(r.recPricingRi3yrPartialUpfrontRecurringYearlyUSD).toBeUndefined();
    });
  });

  describe('storage cost — gp3', () => {
    const pricing = {
      onDemandHourlyUSD: 1,
      licenseModel: 'Bring your own license' as const,
      storagePricing: {
        storagePerGBMonth: 0.1,
        iopsPerIOPSMonth: 0.02,
        throughputPerMiBpsMonth: 0.08,
      },
    };

    it('charges only base storage when IOPS/throughput are at or below baseline', () => {
      // Oracle small volume (< 200 GiB): baseline 3000 IOPS / 125 MiBps.
      const r = computeInstanceCostEstimates(
        specWithPricing(pricing),
        {
          storageType: 'gp3',
          storageSizeGB: 100,
          provisionedIOPS: 3000,
          provisionedThroughputMiBps: 125,
        },
        false,
        'oracle',
      );
      const baseStorage = 100 * 0.1 * MONTHS_PER_YEAR; // 120
      expect(r.recStorageYearlyUSD).toBe(baseStorage);
      // On-demand = compute + storage.
      expect(r.recPricingYearlyUSD).toBe(1 * HOURS_PER_YEAR + baseStorage);
    });

    it('bills gp3 IOPS/throughput above the small-volume baseline (Oracle < 200 GiB)', () => {
      const r = computeInstanceCostEstimates(
        specWithPricing(pricing),
        {
          storageType: 'gp3',
          storageSizeGB: 150,
          provisionedIOPS: 5000, // 2000 over the 3000 baseline
          provisionedThroughputMiBps: 225, // 100 over the 125 baseline
        },
        false,
        'oracle',
      );
      const base = 150 * 0.1 * MONTHS_PER_YEAR;
      const iops = (5000 - 3000) * 0.02 * MONTHS_PER_YEAR;
      const tput = (225 - 125) * 0.08 * MONTHS_PER_YEAR;
      expect(r.recStorageYearlyUSD).toBeCloseTo(base + iops + tput, 6);
    });

    it('uses the large-volume baseline for Oracle volumes >= 200 GiB', () => {
      // 12000 IOPS / 500 MiBps baseline; provisioned equals baseline → no extra.
      const r = computeInstanceCostEstimates(
        specWithPricing(pricing),
        {
          storageType: 'gp3',
          storageSizeGB: 500,
          provisionedIOPS: 12000,
          provisionedThroughputMiBps: 500,
        },
        false,
        'oracle',
      );
      expect(r.recStorageYearlyUSD).toBe(500 * 0.1 * MONTHS_PER_YEAR);
    });

    it('bills Oracle large-volume IOPS above the 12000 baseline', () => {
      const r = computeInstanceCostEstimates(
        specWithPricing(pricing),
        {
          storageType: 'gp3',
          storageSizeGB: 500,
          provisionedIOPS: 16000, // 4000 over the 12000 large baseline
        },
        false,
        'oracle',
      );
      const base = 500 * 0.1 * MONTHS_PER_YEAR;
      const iops = (16000 - 12000) * 0.02 * MONTHS_PER_YEAR;
      expect(r.recStorageYearlyUSD).toBeCloseTo(base + iops, 6);
    });

    it('always uses the 3000/125 single-tier baseline for SQL Server, even on large volumes', () => {
      // Same 500 GiB volume as the Oracle large-volume test, but SQL Server has
      // NO second tier: baseline stays at 3000 IOPS / 125 MiBps, so the same
      // provisioned values are billed above the SMALL baseline.
      const r = computeInstanceCostEstimates(
        specWithPricing(pricing),
        {
          storageType: 'gp3',
          storageSizeGB: 500,
          provisionedIOPS: 12000,
          provisionedThroughputMiBps: 500,
        },
        false,
        'sqlserver',
      );
      const base = 500 * 0.1 * MONTHS_PER_YEAR;
      const iops = (12000 - 3000) * 0.02 * MONTHS_PER_YEAR;
      const tput = (500 - 125) * 0.08 * MONTHS_PER_YEAR;
      expect(r.recStorageYearlyUSD).toBeCloseTo(base + iops + tput, 6);
      expect(r.costEventTrail.join(' ')).toContain(
        'SQL Server single-tier gp3 baseline',
      );
    });
  });

  describe('storage cost — io2', () => {
    it('bills every provisioned io2 IOPS (no free baseline)', () => {
      const r = computeInstanceCostEstimates(
        specWithPricing({
          onDemandHourlyUSD: 1,
          licenseModel: 'Bring your own license',
          storagePricing: {
            storagePerGBMonth: 0.125,
            iopsPerIOPSMonth: 0.065,
          },
        }),
        {
          storageType: 'io2',
          storageSizeGB: 1000,
          provisionedIOPS: 40000,
        },
        false,
        'oracle',
      );
      const base = 1000 * 0.125 * MONTHS_PER_YEAR;
      const iops = 40000 * 0.065 * MONTHS_PER_YEAR;
      expect(r.recStorageYearlyUSD).toBeCloseTo(base + iops, 6);
    });
  });

  describe('unbundled SQL Server license fee', () => {
    // Instance price is compute-only; Windows + SQL Server licenses billed
    // separately per vCPU-hour and folded into every pricing scenario.
    const licensePricing = {
      windowsPerVCpuHourUSD: 0.02,
      sqlServerPerVCpuHourUSD: 0.15,
      windowsBillableVCpu: 4,
      sqlServerBillableVCpu: 4,
      windowsHourlyUSD: 0.08, // 0.02 × 4
      sqlServerHourlyUSD: 0.6, // 0.15 × 4
      totalHourlyUSD: 0.68, // 0.08 + 0.6
    };
    const spec = specWithPricing({
      onDemandHourlyUSD: 1,
      licenseModel: 'License included',
      unbundledLicensing: true,
      licensePricing,
      ri3yrFullUpfront: { upfrontUSD: 15000 },
    });

    it('adds the license fee to on-demand and reports recLicenseYearlyUSD', () => {
      const r = computeInstanceCostEstimates(
        spec,
        undefined,
        false,
        'sqlserver',
      );
      const licenseYearly = 0.68 * HOURS_PER_YEAR;
      expect(r.recLicenseYearlyUSD).toBeCloseTo(licenseYearly, 6);
      expect(r.recPricingYearlyUSD).toBeCloseTo(
        1 * HOURS_PER_YEAR + licenseYearly,
        6,
      );
    });

    it('adds the same license fee on top of reserved-instance scenarios', () => {
      const r = computeInstanceCostEstimates(
        spec,
        undefined,
        false,
        'sqlserver',
      );
      const licenseYearly = 0.68 * HOURS_PER_YEAR;
      // RIs cover compute only — the license fee still applies.
      expect(r.recPricingRi3yrFullUpfrontYearlyUSD).toBeCloseTo(
        15000 / 3 + licenseYearly,
        6,
      );
    });

    it('bills Windows only and says so for a BYOM instance', () => {
      // BYOM: the customer supplies the SQL Server media under Software
      // Assurance, so AWS publishes a Windows rate and no SQL Server rate.
      const r = computeInstanceCostEstimates(
        specWithPricing({
          onDemandHourlyUSD: 1,
          licenseModel: 'Bring your own media',
          unbundledLicensing: true,
          licensePricing: {
            windowsPerVCpuHourUSD: 0.046,
            sqlServerPerVCpuHourUSD: 0,
            windowsBillableVCpu: 4,
            sqlServerBillableVCpu: 0,
            windowsHourlyUSD: 0.184,
            sqlServerHourlyUSD: 0,
            totalHourlyUSD: 0.184,
          },
        }),
        undefined,
        false,
        'sqlserver',
      );

      expect(r.recLicenseYearlyUSD).toBeCloseTo(0.184 * HOURS_PER_YEAR, 6);
      const trail = r.costEventTrail.join('\n');
      // The per-core minimum must not be quoted against a fee AWS never charged.
      expect(trail).toContain(
        '[License] SQL Server: not billed by AWS — the customer supplies the license',
      );
      expect(trail).not.toContain('min 4 licensed cores');
      expect(trail).toContain('AWS bills no SQL Server license');
    });

    it('does not add a license fee when licensePricing is absent', () => {
      const r = computeInstanceCostEstimates(
        specWithPricing({
          onDemandHourlyUSD: 1,
          licenseModel: 'License included',
          unbundledLicensing: false,
        }),
        undefined,
        false,
        'sqlserver',
      );
      expect(r.recLicenseYearlyUSD).toBeUndefined();
      expect(r.recPricingYearlyUSD).toBe(1 * HOURS_PER_YEAR);
    });
  });

  describe('Multi-AZ', () => {
    it('notes Multi-AZ in the event trail (compute doubling is applied upstream)', () => {
      // computeInstanceCostEstimates receives the already-doubled Multi-AZ
      // hourly rate; the requireMultiAZ flag only drives trail messaging here.
      const r = computeInstanceCostEstimates(
        specWithPricing({
          onDemandHourlyUSD: 2, // already doubled upstream for Multi-AZ
          licenseModel: 'Bring your own license',
        }),
        undefined,
        true,
        'oracle',
      );
      expect(r.recPricingYearlyUSD).toBe(2 * HOURS_PER_YEAR);
      expect(r.costEventTrail.join(' ')).toContain('Multi-AZ');
    });
  });

  describe('RDS Database Savings Plan (1yr No Upfront)', () => {
    it('computes the SP yearly cost as the SP hourly rate × HOURS_PER_YEAR', () => {
      const r = computeInstanceCostEstimates(
        specWithPricing({
          onDemandHourlyUSD: 1,
          savingsPlanHourlyUSD: 0.65, // ~35% off on-demand
          licenseModel: 'Bring your own license',
        }),
      );
      expect(r.recPricingSavingsPlan1yrYearlyUSD).toBe(0.65 * HOURS_PER_YEAR);
      // ...and it undercuts on-demand.
      expect(r.recPricingSavingsPlan1yrYearlyUSD!).toBeLessThan(
        r.recPricingYearlyUSD!,
      );
    });

    it('omits the SP scenario (and stays silent) when the instance is not SP-eligible', () => {
      const r = computeInstanceCostEstimates(
        specWithPricing({
          onDemandHourlyUSD: 1,
          licenseModel: 'License included',
          // bundled license-included → not eligible → savingsPlanEligible unset
        }),
      );
      expect(r.recPricingSavingsPlan1yrYearlyUSD).toBeUndefined();
      expect(r.costEventTrail.join(' ')).not.toContain('Savings Plan');
    });

    it('notes "no rate published" when eligible but no SP rate resolved', () => {
      const r = computeInstanceCostEstimates(
        specWithPricing({
          onDemandHourlyUSD: 1,
          licenseModel: 'Bring your own license',
          savingsPlanEligible: true,
          // no savingsPlanHourlyUSD, no savingsPlanUnavailableReason
        }),
        undefined,
        false,
        'sqlserver',
      );
      expect(r.recPricingSavingsPlan1yrYearlyUSD).toBeUndefined();
      const trail = r.costEventTrail.join(' ');
      expect(trail).toContain('[Savings Plan 1yr No Upfront]');
      expect(trail).toContain('No Database Savings Plan rate is published');
    });

    it('surfaces a denied/failed Savings Plans API call in the trail', () => {
      const r = computeInstanceCostEstimates(
        specWithPricing({
          onDemandHourlyUSD: 1,
          licenseModel: 'Bring your own license',
          savingsPlanEligible: true,
          savingsPlanUnavailableReason: {
            name: 'AccessDeniedException',
            message: 'User is not authorized to perform: savingsplans:...',
          },
        }),
      );
      expect(r.recPricingSavingsPlan1yrYearlyUSD).toBeUndefined();
      const trail = r.costEventTrail.join(' ');
      expect(trail).toContain('[Savings Plan 1yr No Upfront] Unavailable');
      expect(trail).toContain('AccessDeniedException');
      expect(trail).toContain('savingsplans:DescribeSavingsPlansOfferingRates');
    });

    it('adds storage and the unbundled SQL Server license on top of the SP rate', () => {
      const r = computeInstanceCostEstimates(
        specWithPricing({
          onDemandHourlyUSD: 1,
          savingsPlanHourlyUSD: 0.65,
          licenseModel: 'License included',
          unbundledLicensing: true,
          licensePricing: {
            windowsPerVCpuHourUSD: 0.02,
            sqlServerPerVCpuHourUSD: 0.15,
            windowsBillableVCpu: 4,
            sqlServerBillableVCpu: 4,
            windowsHourlyUSD: 0.08,
            sqlServerHourlyUSD: 0.6,
            totalHourlyUSD: 0.68,
          },
          storagePricing: { storagePerGBMonth: 0.1 },
        }),
        { storageType: 'gp3', storageSizeGB: 200 },
        false,
        'sqlserver',
      );
      const storage = 200 * 0.1 * MONTHS_PER_YEAR;
      const license = 0.68 * HOURS_PER_YEAR;
      // SP discounts the compute price only; storage + license are unchanged.
      expect(r.recPricingSavingsPlan1yrYearlyUSD).toBeCloseTo(
        0.65 * HOURS_PER_YEAR + storage + license,
        6,
      );
    });
  });

  it('combines compute, storage and license into every scenario', () => {
    const r = computeInstanceCostEstimates(
      specWithPricing({
        onDemandHourlyUSD: 1,
        licenseModel: 'License included',
        unbundledLicensing: true,
        licensePricing: {
          windowsPerVCpuHourUSD: 0.02,
          sqlServerPerVCpuHourUSD: 0.15,
          windowsBillableVCpu: 4,
          sqlServerBillableVCpu: 4,
          windowsHourlyUSD: 0.08,
          sqlServerHourlyUSD: 0.6,
          totalHourlyUSD: 0.68,
        },
        storagePricing: { storagePerGBMonth: 0.1 },
        ri1yrFullUpfront: { upfrontUSD: 6000 },
      }),
      { storageType: 'gp3', storageSizeGB: 200 },
      false,
      'sqlserver',
    );
    const storage = 200 * 0.1 * MONTHS_PER_YEAR;
    const license = 0.68 * HOURS_PER_YEAR;
    expect(r.recStorageYearlyUSD).toBeCloseTo(storage, 6);
    expect(r.recLicenseYearlyUSD).toBeCloseTo(license, 6);
    expect(r.recPricingYearlyUSD).toBeCloseTo(
      1 * HOURS_PER_YEAR + storage + license,
      6,
    );
    expect(r.recPricingRi1yrFullUpfrontYearlyUSD).toBeCloseTo(
      6000 + storage + license,
      6,
    );
  });

  describe('read-replica cost', () => {
    // A replica priced Single-AZ: compute + storage + license, × count.
    const replicaPricing = {
      onDemandHourlyUSD: 0.4,
      licenseModel: 'License included' as const,
      unbundledLicensing: true,
      licensePricing: {
        windowsPerVCpuHourUSD: 0.02,
        sqlServerPerVCpuHourUSD: 0.15,
        windowsBillableVCpu: 4,
        sqlServerBillableVCpu: 4,
        windowsHourlyUSD: 0.08,
        sqlServerHourlyUSD: 0.6,
        totalHourlyUSD: 0.68,
      },
      storagePricing: { storagePerGBMonth: 0.1 },
    };

    function makeReplica(count: number): ReadReplicaSizing {
      return {
        count,
        instanceType: 'db.r5.xlarge',
        pricing: replicaPricing,
        storage: { storageType: 'gp3', storageSizeGB: 100 },
      };
    }

    it('computes per-replica compute + storage + license × count', () => {
      const trail: string[] = [];
      const total = computeReadReplicaYearlyCost(
        makeReplica(2),
        'sqlserver',
        trail,
      );
      const perReplica =
        0.4 * HOURS_PER_YEAR + // compute
        100 * 0.1 * MONTHS_PER_YEAR + // storage
        0.68 * HOURS_PER_YEAR; // license
      expect(total).toBeCloseTo(perReplica * 2, 6);
      expect(trail.join(' ')).toContain('Read Replica Cost');
    });

    it('returns 0 for no replica, count 0, or missing pricing', () => {
      expect(computeReadReplicaYearlyCost(undefined, 'oracle', [])).toBe(0);
      expect(
        computeReadReplicaYearlyCost(
          { count: 0, instanceType: 'db.r5.xlarge' },
          'oracle',
          [],
        ),
      ).toBe(0);
      const trail: string[] = [];
      expect(
        computeReadReplicaYearlyCost(
          { count: 2, instanceType: 'db.r5.xlarge' }, // no pricing
          'oracle',
          trail,
        ),
      ).toBe(0);
      expect(trail.join(' ')).toContain('no pricing available');
    });

    it('adds the read-replica total to every pricing scenario', () => {
      const masterPricing = {
        onDemandHourlyUSD: 1,
        licenseModel: 'Bring your own license' as const,
        ri1yrFullUpfront: { upfrontUSD: 6000 },
        ri3yrFullUpfront: { upfrontUSD: 15000 },
        ri3yrPartialUpfront: { upfrontUSD: 9000, hourlyUSD: 0.5 },
        savingsPlanHourlyUSD: 0.65,
      };
      const replica = makeReplica(1);
      const replicaTotal = computeReadReplicaYearlyCost(replica, 'oracle', []);

      const withReplica = computeInstanceCostEstimates(
        specWithPricing(masterPricing),
        undefined,
        false,
        'oracle',
        replica,
      );
      const without = computeInstanceCostEstimates(
        specWithPricing(masterPricing),
        undefined,
        false,
        'oracle',
      );

      expect(withReplica.recReadReplicaYearlyUSD).toBeCloseTo(replicaTotal, 6);
      expect(withReplica.recPricingYearlyUSD!).toBeCloseTo(
        without.recPricingYearlyUSD! + replicaTotal,
        6,
      );
      expect(withReplica.recPricingRi1yrFullUpfrontYearlyUSD!).toBeCloseTo(
        without.recPricingRi1yrFullUpfrontYearlyUSD! + replicaTotal,
        6,
      );
      expect(withReplica.recPricingRi3yrFullUpfrontYearlyUSD!).toBeCloseTo(
        without.recPricingRi3yrFullUpfrontYearlyUSD! + replicaTotal,
        6,
      );
      expect(withReplica.recPricingRi3yrPartialUpfrontYearlyUSD!).toBeCloseTo(
        without.recPricingRi3yrPartialUpfrontYearlyUSD! + replicaTotal,
        6,
      );
      expect(withReplica.recPricingSavingsPlan1yrYearlyUSD!).toBeCloseTo(
        without.recPricingSavingsPlan1yrYearlyUSD! + replicaTotal,
        6,
      );
    });

    it('leaves recReadReplicaYearlyUSD undefined when there is no replica', () => {
      const r = computeInstanceCostEstimates(
        specWithPricing({
          onDemandHourlyUSD: 1,
          licenseModel: 'Bring your own license',
        }),
      );
      expect(r.recReadReplicaYearlyUSD).toBeUndefined();
    });
  });
});
