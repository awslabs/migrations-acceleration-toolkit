/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { getStoragePricing } from '../pricing-client';

/**
 * Peak overhead factor during Import (both the .dmp and the Import workspace
 * are allocated). Not used for the long-lived cost projection (§6.1.6 uses
 * only the post-`fremove` factor below) — kept for reference/completeness.
 */
export const ROUTE_B_OVERHEAD_FACTOR_DURING_IMPORT = 2;

/**
 * Long-lived overhead factor after `UTL_FILE.fremove` deletes the .dmp file.
 * RDS for Oracle cannot shrink `AllocatedStorage` in place and has no
 * Blue/Green Deployment support (§6.1.4), so the post-fremove allocation is
 * assumed to persist for the full retention horizon.
 */
export const ROUTE_B_OVERHEAD_FACTOR_LONG_LIVED = 1;

/** Default retention horizon (months) when the customer has not supplied one. */
export const DEFAULT_ROUTE_B_RETENTION_MONTHS = 12;

export interface RouteBCostProjection {
  strandedGbPerDb: number;
  ebsGp3PricePerGbMonth: number;
  retentionMonths: number;
  projectedCostUsd: number;
  exceedsThreshold: boolean;
}

/**
 * Projects the cumulative stranded-EBS cost for a single database migrated
 * via Route B (S3 → RDS EBS), per §6.1.6's cost model:
 *
 *   stranded_gb_per_db = dump_size_gb * overhead_factor
 *   cost_usd = stranded_gb_per_db * ebs_gp3_price_per_gb_month * retention_months
 *
 * Returns `undefined` if gp3 storage pricing is unavailable for the region
 * (e.g. pricing API outage) — the caller should treat this as "cost unknown"
 * rather than silently reporting $0, since a missing rate is not the same as
 * a zero-cost projection.
 */
export async function projectRouteBCost(
  region: string,
  dumpSizeGb: number,
  costThresholdUsd: number | undefined,
  retentionMonths: number = DEFAULT_ROUTE_B_RETENTION_MONTHS,
): Promise<RouteBCostProjection | undefined> {
  const storagePricing = await getStoragePricing(
    region,
    'gp3',
    'Oracle',
    'Single-AZ',
  );
  if (!storagePricing) {
    return undefined;
  }

  const strandedGbPerDb =
    dumpSizeGb * ROUTE_B_OVERHEAD_FACTOR_LONG_LIVED;
  const projectedCostUsd =
    strandedGbPerDb * storagePricing.storagePerGBMonth * retentionMonths;

  return {
    strandedGbPerDb,
    ebsGp3PricePerGbMonth: storagePricing.storagePerGBMonth,
    retentionMonths,
    projectedCostUsd,
    exceedsThreshold:
      costThresholdUsd !== undefined && projectedCostUsd > costThresholdUsd,
  };
}
