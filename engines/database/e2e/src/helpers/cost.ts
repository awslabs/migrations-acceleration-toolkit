/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * Cost formulas mirrored ONCE from the engine so specs can recompute the
 * expected yearly figures from the inputs the engine printed to the Assessment
 * Event Trail, then assert the displayed cells match.
 *
 * Sources (packages/api/src/procedures/assessment.ts):
 *   HOURS_PER_YEAR = 730 * 12 = 8760            (assessment.ts:73)
 *   MONTHS_PER_YEAR = 12                          (assessment.ts:77)
 *   SQL_SERVER_MIN_LICENSED_VCPU = 4              (assessment.ts:113)
 *   gp3 baselines 3000/125 (<200GiB) & 12000/500 (>=200GiB); SQL single-tier 3000/125
 *                                                 (assessment.ts:89-163)
 *   Scenario totals = component + storage + license + replica
 *                                                 (assessment.ts:402-495)
 */

export const HOURS_PER_YEAR = 730 * 12; // 8760
export const MONTHS_PER_YEAR = 12;
export const SQL_SERVER_MIN_LICENSED_VCPU = 4;

export const GP3_LARGE_VOLUME_THRESHOLD_GIB = 200;
export const GP3_BASELINE_IOPS_SMALL = 3_000;
export const GP3_BASELINE_IOPS_LARGE = 12_000;
export const GP3_BASELINE_THROUGHPUT_SMALL_MIBPS = 125;
export const GP3_BASELINE_THROUGHPUT_LARGE_MIBPS = 500;

export type Engine = 'oracle' | 'sqlserver';

/**
 * gp3 free baseline for (engine, size). SQL Server is single-tier (always the
 * small baseline); Oracle uses the two-tier model gated on the 200 GiB threshold.
 */
export function gp3Baseline(
  engine: Engine,
  storageSizeGB: number,
): { iops: number; throughputMiBps: number } {
  const isLargeVolume =
    engine !== 'sqlserver' && storageSizeGB >= GP3_LARGE_VOLUME_THRESHOLD_GIB;
  return {
    iops: isLargeVolume ? GP3_BASELINE_IOPS_LARGE : GP3_BASELINE_IOPS_SMALL,
    throughputMiBps: isLargeVolume
      ? GP3_BASELINE_THROUGHPUT_LARGE_MIBPS
      : GP3_BASELINE_THROUGHPUT_SMALL_MIBPS,
  };
}

export interface StorageRates {
  storagePerGBMonth: number;
  iopsPerIOPSMonth?: number;
  throughputPerMiBpsMonth?: number;
}

export interface StorageInput {
  storageType: 'gp3' | 'gp2' | 'io1' | 'io2';
  storageSizeGB: number;
  provisionedIOPS?: number;
  provisionedThroughputMiBps?: number;
}

/**
 * Recompute yearly storage cost. Mirrors computeStorageYearlyCost. Useful when a
 * spec has the raw storage rates; most specs instead read the engine's own
 * `[Storage Cost] Total ...` line via the trail (more robust to live pricing).
 */
export function expectedStorageYearly(
  engine: Engine,
  input: StorageInput,
  rates: StorageRates,
): number {
  let cost = input.storageSizeGB * rates.storagePerGBMonth * MONTHS_PER_YEAR;

  if (input.storageType === 'gp3') {
    const base = gp3Baseline(engine, input.storageSizeGB);
    if (input.provisionedIOPS && rates.iopsPerIOPSMonth) {
      const billable = Math.max(0, input.provisionedIOPS - base.iops);
      cost += billable * rates.iopsPerIOPSMonth * MONTHS_PER_YEAR;
    }
    if (input.provisionedThroughputMiBps && rates.throughputPerMiBpsMonth) {
      const billable = Math.max(
        0,
        input.provisionedThroughputMiBps - base.throughputMiBps,
      );
      cost += billable * rates.throughputPerMiBpsMonth * MONTHS_PER_YEAR;
    }
  } else if (
    (input.storageType === 'io1' || input.storageType === 'io2') &&
    input.provisionedIOPS &&
    rates.iopsPerIOPSMonth
  ) {
    // Every provisioned IOPS billed, no free baseline.
    cost += input.provisionedIOPS * rates.iopsPerIOPSMonth * MONTHS_PER_YEAR;
  }
  return cost;
}

/**
 * Components common to every pricing scenario: storage + unbundled license +
 * read replicas are added on top of each compute figure.
 */
export interface CommonCostInputs {
  storageYearlyUSD: number;
  licenseYearlyUSD?: number;
  readReplicaYearlyUSD?: number;
}

function commonSum(c: CommonCostInputs): number {
  return (
    c.storageYearlyUSD +
    (c.licenseYearlyUSD ?? 0) +
    (c.readReplicaYearlyUSD ?? 0)
  );
}

/** On-demand yearly = hourly × 8760 + storage + license + replica. */
export function expectedOnDemandYearly(
  onDemandHourlyUSD: number,
  common: CommonCostInputs,
): number {
  return onDemandHourlyUSD * HOURS_PER_YEAR + commonSum(common);
}

/** Savings Plan 1yr yearly = SP hourly × 8760 + storage + license + replica. */
export function expectedSavingsPlanYearly(
  savingsPlanHourlyUSD: number,
  common: CommonCostInputs,
): number {
  return savingsPlanHourlyUSD * HOURS_PER_YEAR + commonSum(common);
}

/** RI 1yr full upfront = upfront + storage + license + replica. */
export function expectedRi1yrFullYearly(
  upfrontUSD: number,
  common: CommonCostInputs,
): number {
  return upfrontUSD + commonSum(common);
}

/** RI 3yr full upfront = upfront/3 + storage + license + replica. */
export function expectedRi3yrFullYearly(
  upfrontUSD: number,
  common: CommonCostInputs,
): number {
  return upfrontUSD / 3 + commonSum(common);
}

/** RI 3yr partial upfront (total) = upfront/3 + hourly×8760 + common. */
export function expectedRi3yrPartialYearly(
  upfrontUSD: number,
  hourlyUSD: number,
  common: CommonCostInputs,
): number {
  return upfrontUSD / 3 + hourlyUSD * HOURS_PER_YEAR + commonSum(common);
}

/** RI 3yr partial upfront (recurring only) = hourly×8760 + common. */
export function expectedRi3yrPartialRecurringYearly(
  hourlyUSD: number,
  common: CommonCostInputs,
): number {
  return hourlyUSD * HOURS_PER_YEAR + commonSum(common);
}
