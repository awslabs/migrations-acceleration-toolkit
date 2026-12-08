/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { publicProcedure } from '../init.js';
import {
  AssessmentInputSchema,
  AssessmentTaskStateSchema,
  type IAssessmentTaskState,
  type IAssessmentProgressUpdate,
} from '../schema/assessment.js';
import { type IInventoryData } from '../schema/discovery.js';
import { type IInventoryRecord } from '../schema/inventory.js';
import {
  asSqlServerRecord,
  type ISqlServerInventoryRecord,
} from '../schema/sqlserver-inventory.js';
import { computeFieldDiff } from '../schema/revision-history.js';
import type {
  IRevisionHistory,
  IRevisionMetadata,
} from '../schema/revision-history.js';
import { TaskTokenInputSchema } from '../schema/task.js';
import {
  appendScopedRevisionMetadata,
  deriveInventoryScope,
  findLatestRevisionInScope,
  saveRevisionInScope,
} from './inventory-io.js';
import { loadRevisionHistory } from './revision-history-io.js';
import { loadStageEntities } from './inventory-entities.js';
import {
  buildRecommendationOverrides,
  findActiveManualOverrides,
} from './assessment-overrides.js';
import { getOracleAssessment } from '../assessment-workflows/oracle/assessment.js';
import { usesRacFeature } from '../assessment-workflows/oracle/config.js';
import { getSqlServerAssessment } from '../assessment-workflows/sql-server/assessment.js';
import {
  validateRegions,
  REGION_VALIDATION_ERRORS,
} from '../assessment-workflows/region-validation.js';
import { mapWithConcurrency } from '../utils/concurrency.js';
import { errorMessage } from '../utils/errors.js';
import { sleep } from '../utils/sleep.js';
import { enrichRecordsWithLaborCost } from '../dbc-calculator/index.js';
import {
  OracleAssessmentInput,
  OracleAssessmentQuestionnaires,
  OracleUtilisationMetrics,
  RdsInstanceSpec,
  RdsStoragePricing,
  ReadReplicaSizing,
  RecommendationOverrides,
  SqlServerAssessmentInput,
  SqlServerAssessmentQuestionnaires,
  SqlServerUtilisationMetrics,
} from '../assessment-workflows/types';
import { TRPCError } from '@trpc/server';
import { createTaskStateStore } from './task-state-store.js';
import { scopedTablesWithoutPk } from './oracle-dms-scope.js';

const { ensureTasksDir, readTaskState, writeTaskState } =
  createTaskStateStore<IAssessmentTaskState>('assessment');

/** Assessment sleep duration in milliseconds */
const ASSESSMENT_DELAY_MS = 180_000;

/** How often to update progress during the sleep phase (ms) */
const PROGRESS_INTERVAL_MS = 1_000;

/**
 * Maximum number of records assessed concurrently. Each record's sizing makes
 * several RDS/EC2/pricing calls that resolve credentials (IMDSv2 on EC2), so an
 * unbounded fan-out over a large inventory throttles IMDS and yields spurious
 * credential failures. A small pool keeps that pressure bounded.
 */
const ASSESSMENT_CONCURRENCY = 5;

/** Hours in a year used for cost estimation (730 hours × 12 months) */
const HOURS_PER_YEAR = 730 * 12;

/** Months in a year */
const MONTHS_PER_YEAR = 12;

/**
 * GP3 baseline provisioned IOPS (included at no additional charge).
 *
 * Oracle (and most engines) use a two-tier model based on volume size:
 * - Volumes < 200 GiB: 3,000 IOPS baseline
 * - Volumes >= 200 GiB: 12,000 IOPS baseline
 *
 * SQL Server has NO second tier — the baseline is always 3,000 IOPS
 * regardless of storage size.
 */
const GP3_BASELINE_IOPS_SMALL = 3_000;
const GP3_BASELINE_IOPS_LARGE = 12_000;

/**
 * GP3 baseline provisioned throughput (included at no additional charge).
 *
 * Oracle (and most engines) use a two-tier model based on volume size:
 * - Volumes < 200 GiB: 125 MiBps baseline
 * - Volumes >= 200 GiB: 500 MiBps baseline
 *
 * SQL Server has NO second tier — the baseline is always 125 MiBps
 * regardless of storage size.
 */
const GP3_BASELINE_THROUGHPUT_SMALL_MIBPS = 125;
const GP3_BASELINE_THROUGHPUT_LARGE_MIBPS = 500;

/** GP3 volume size threshold for baseline tiers (two-tier engines only) */
const GP3_LARGE_VOLUME_THRESHOLD_GIB = 200;

/**
 * SQL Server per-core licensing floor (used only for event-trail messaging
 * here; the billable vCPU figures are computed upstream in rds-client). SQL
 * Server is licensed for a minimum of 4 cores even on smaller instances.
 */
const SQL_SERVER_MIN_LICENSED_VCPU = 4;

/**
 * Storage cost input parameters for calculating yearly storage costs.
 */
interface StorageCostInput {
  /** Storage type: gp3, gp2, io1, or io2 */
  storageType: 'gp3' | 'gp2' | 'io1' | 'io2';
  /** Storage size in GB */
  storageSizeGB: number;
  /** Provisioned IOPS (only relevant for gp3 above baseline, io1, io2) */
  provisionedIOPS?: number;
  /** Provisioned throughput in MiB/s (only relevant for gp3 above baseline) */
  provisionedThroughputMiBps?: number;
}

/**
 * Compute the yearly storage cost for a single volume set from its rates,
 * optionally appending a detailed breakdown to `costEventTrail`.
 *
 * Extracted so both the master instance and each read replica cost storage the
 * same way (gp3 two-tier baseline for Oracle vs single-tier for SQL Server,
 * io1/io2 provisioned IOPS). `labelPrefix` distinguishes replica trail lines
 * (e.g. `Read Replica Storage Cost`) from the master's (`Storage Cost`).
 */
function computeStorageYearlyCost(
  storageInput: StorageCostInput,
  rates: RdsStoragePricing,
  engine: 'oracle' | 'sqlserver',
  costEventTrail?: string[],
  labelPrefix = 'Storage Cost',
): number {
  costEventTrail?.push(
    `[${labelPrefix}] Type: ${storageInput.storageType}, Size: ${storageInput.storageSizeGB} GB, ` +
      `Rate: $${rates.storagePerGBMonth}/GB-month`,
  );

  const baseStorageCost =
    storageInput.storageSizeGB * rates.storagePerGBMonth * MONTHS_PER_YEAR;
  costEventTrail?.push(
    `[${labelPrefix}] Base storage: ${storageInput.storageSizeGB} GB × $${rates.storagePerGBMonth}/GB-month × ${MONTHS_PER_YEAR} months = $${baseStorageCost.toFixed(2)}/year`,
  );
  let storageYearlyCost = baseStorageCost;

  if (storageInput.storageType === 'gp3') {
    // SQL Server has a single gp3 baseline tier (always 3,000 IOPS /
    // 125 MiBps) regardless of volume size. Oracle and other engines use
    // the two-tier model gated on the 200 GiB threshold.
    const isLargeVolume =
      engine !== 'sqlserver' &&
      storageInput.storageSizeGB >= GP3_LARGE_VOLUME_THRESHOLD_GIB;
    if (storageInput.provisionedIOPS && rates.iopsPerIOPSMonth) {
      const freeIOPS = isLargeVolume
        ? GP3_BASELINE_IOPS_LARGE
        : GP3_BASELINE_IOPS_SMALL;
      const billableIOPS = Math.max(0, storageInput.provisionedIOPS - freeIOPS);
      const iopsCost = billableIOPS * rates.iopsPerIOPSMonth * MONTHS_PER_YEAR;
      const baselineReason =
        engine === 'sqlserver'
          ? 'SQL Server single-tier gp3 baseline'
          : `volume ${storageInput.storageSizeGB} GB ${isLargeVolume ? '>=' : '<'} ${GP3_LARGE_VOLUME_THRESHOLD_GIB} GiB threshold`;
      costEventTrail?.push(
        `[${labelPrefix}] GP3 IOPS: provisioned=${storageInput.provisionedIOPS}, ` +
          `baseline=${freeIOPS} (${baselineReason}), ` +
          `billable=max(0, ${storageInput.provisionedIOPS} - ${freeIOPS}) = ${billableIOPS}`,
      );
      costEventTrail?.push(
        `[${labelPrefix}] GP3 IOPS cost: ${billableIOPS} IOPS × $${rates.iopsPerIOPSMonth}/IOPS-month × ${MONTHS_PER_YEAR} months = $${iopsCost.toFixed(2)}/year`,
      );
      storageYearlyCost += iopsCost;
    }
    if (
      storageInput.provisionedThroughputMiBps &&
      rates.throughputPerMiBpsMonth
    ) {
      const freeThroughput = isLargeVolume
        ? GP3_BASELINE_THROUGHPUT_LARGE_MIBPS
        : GP3_BASELINE_THROUGHPUT_SMALL_MIBPS;
      const billableThroughput = Math.max(
        0,
        storageInput.provisionedThroughputMiBps - freeThroughput,
      );
      const throughputCost =
        billableThroughput * rates.throughputPerMiBpsMonth * MONTHS_PER_YEAR;
      const baselineReason =
        engine === 'sqlserver'
          ? 'SQL Server single-tier gp3 baseline'
          : `volume ${storageInput.storageSizeGB} GB ${isLargeVolume ? '>=' : '<'} ${GP3_LARGE_VOLUME_THRESHOLD_GIB} GiB threshold`;
      costEventTrail?.push(
        `[${labelPrefix}] GP3 Throughput: provisioned=${storageInput.provisionedThroughputMiBps} MiBps, ` +
          `baseline=${freeThroughput} MiBps (${baselineReason}), ` +
          `billable=max(0, ${storageInput.provisionedThroughputMiBps} - ${freeThroughput}) = ${billableThroughput} MiBps`,
      );
      costEventTrail?.push(
        `[${labelPrefix}] GP3 Throughput cost: ${billableThroughput} MiBps × $${rates.throughputPerMiBpsMonth}/MiBps-month × ${MONTHS_PER_YEAR} months = $${throughputCost.toFixed(2)}/year`,
      );
      storageYearlyCost += throughputCost;
    }
  } else if (
    (storageInput.storageType === 'io1' ||
      storageInput.storageType === 'io2') &&
    storageInput.provisionedIOPS &&
    rates.iopsPerIOPSMonth
  ) {
    const iopsCost =
      storageInput.provisionedIOPS * rates.iopsPerIOPSMonth * MONTHS_PER_YEAR;
    costEventTrail?.push(
      `[${labelPrefix}] ${storageInput.storageType.toUpperCase()} IOPS: ${storageInput.provisionedIOPS} IOPS × $${rates.iopsPerIOPSMonth}/IOPS-month × ${MONTHS_PER_YEAR} months = $${iopsCost.toFixed(2)}/year`,
    );
    storageYearlyCost += iopsCost;
  }

  return storageYearlyCost;
}

/**
 * Compute the total yearly cost of the read-replica tier (per-replica compute +
 * storage + unbundled SQL Server license, all Single-AZ) × replica count, and
 * append a breakdown to the trail. Returns 0 when no replica or no pricing.
 *
 * Exported for unit testing of the read-replica cost arithmetic in isolation.
 */
export function computeReadReplicaYearlyCost(
  readReplica: ReadReplicaSizing | undefined,
  engine: 'oracle' | 'sqlserver',
  costEventTrail: string[],
): number {
  if (!readReplica || readReplica.count < 1) return 0;

  const { count, instanceType, pricing, storage } = readReplica;
  if (!pricing) {
    costEventTrail.push(
      `[Read Replica Cost] ${count} × ${instanceType}: no pricing available, read-replica cost = $0`,
    );
    return 0;
  }

  // Compute (Single-AZ, on-demand). pricing.onDemandHourlyUSD is the Single-AZ
  // rate because the replica sizing always resolves pricing with 'Single-AZ'.
  const computeYearly = pricing.onDemandHourlyUSD * HOURS_PER_YEAR;

  // Storage — same layout as the master (a replica replicates the master's data).
  let storageYearly = 0;
  if (storage && pricing.storagePricing && storage.storageSizeGB > 0) {
    storageYearly = computeStorageYearlyCost(
      storage,
      pricing.storagePricing,
      engine,
    );
  }

  // Unbundled SQL Server license (Single-AZ), billed per replica.
  let licenseYearly = 0;
  if (pricing.unbundledLicensing && pricing.licensePricing) {
    licenseYearly = pricing.licensePricing.totalHourlyUSD * HOURS_PER_YEAR;
  }

  const perReplicaYearly = computeYearly + storageYearly + licenseYearly;
  const totalYearly = perReplicaYearly * count;

  costEventTrail.push(
    `[Read Replica Cost] Instance type: ${instanceType} (Single-AZ), count: ${count}`,
  );
  costEventTrail.push(
    `[Read Replica Cost] Per replica: $${computeYearly.toFixed(2)} compute` +
      `${storageYearly > 0 ? ` + $${storageYearly.toFixed(2)} storage` : ''}` +
      `${licenseYearly > 0 ? ` + $${licenseYearly.toFixed(2)} license` : ''}` +
      ` = $${perReplicaYearly.toFixed(2)}/year`,
  );
  costEventTrail.push(
    `[Read Replica Cost] Total: $${perReplicaYearly.toFixed(2)}/year × ${count} replica(s) = $${totalYearly.toFixed(2)}/year (added to every pricing scenario)`,
  );

  return totalYearly;
}

/**
 * Compute estimated yearly costs for all pricing scenarios from an RDS instance spec.
 *
 * Formulas (based on AWS pricing.json structure):
 * - On-demand: onDemandHourlyUSD × HOURS_PER_YEAR + storageYearlyCost
 * - 1yr full upfront: upfrontUSD + storageYearlyCost
 * - 3yr full upfront: upfrontUSD / 3 + storageYearlyCost
 * - 3yr partial upfront (total): upfrontUSD / 3 + hourlyUSD × HOURS_PER_YEAR + storageYearlyCost
 * - 3yr partial upfront (recurring only): hourlyUSD × HOURS_PER_YEAR + storageYearlyCost
 *
 * Exported for unit testing of the cost arithmetic in isolation.
 */
export function computeInstanceCostEstimates(
  sizing: RdsInstanceSpec,
  storageInput?: StorageCostInput,
  requireMultiAZ?: boolean,
  engine: 'oracle' | 'sqlserver' = 'oracle',
  readReplica?: ReadReplicaSizing,
): {
  recPricingYearlyUSD?: number;
  recPricingRi1yrFullUpfrontYearlyUSD?: number;
  recPricingRi3yrFullUpfrontYearlyUSD?: number;
  recPricingRi3yrPartialUpfrontYearlyUSD?: number;
  recPricingRi3yrPartialUpfrontRecurringYearlyUSD?: number;
  recPricingSavingsPlan1yrYearlyUSD?: number;
  recStorageYearlyUSD?: number;
  recLicenseYearlyUSD?: number;
  recReadReplicaYearlyUSD?: number;
  recUnbundledLicensing?: boolean;
  costEventTrail: string[];
} {
  const costEventTrail: string[] = [];
  const pricing = sizing.pricing;

  if (!pricing) {
    costEventTrail.push(
      'No pricing data available for this instance, skipping cost estimation.',
    );
    return { costEventTrail };
  }

  costEventTrail.push(
    `[Cost Estimation] Instance: ${sizing.instanceType}, On-demand hourly rate: $${pricing.onDemandHourlyUSD}/hr`,
  );

  if (requireMultiAZ) {
    costEventTrail.push(
      `[Multi-AZ] Multi-AZ deployment is enabled. Instance pricing reflects 2 instances (doubled). Storage pricing uses Multi-AZ rates.`,
    );
  }

  // Unbundled SQL Server instances price compute only in the instance hour;
  // the Windows OS + SQL Server licenses are billed separately per vCPU-hour
  // (the AWS console's "Windows License Price" / "SQL Server License Price"
  // columns). Add this recurring license fee to EVERY pricing scenario — RDS
  // Reserved Instances cover the compute price only, not the separate license
  // charge, so it applies on top of on-demand and all RI options alike.
  let licenseYearlyUSD = 0;
  if (pricing.unbundledLicensing && pricing.licensePricing) {
    const lic = pricing.licensePricing;
    licenseYearlyUSD = lic.totalHourlyUSD * HOURS_PER_YEAR;
    // AWS bills no SQL Server license when the customer supplies the media
    // (BYOM) or the edition's licence is free (Developer), so report that rather
    // than a $0 line annotated with a core minimum that never applied.
    const sqlServerBilled = lic.sqlServerPerVCpuHourUSD > 0;
    costEventTrail.push(
      `[License - Unbundled${requireMultiAZ ? ' - Multi-AZ' : ''}] Instance is unbundled; ${
        sqlServerBilled
          ? 'Windows OS and SQL Server licenses billed separately per vCPU-hour.'
          : 'the Windows OS license is billed separately per vCPU-hour; AWS bills no SQL Server license for this license model.'
      }`,
    );
    costEventTrail.push(
      `[License] Windows OS: $${lic.windowsPerVCpuHourUSD}/vCPU-hr × ${lic.windowsBillableVCpu} vCPU = $${lic.windowsHourlyUSD.toFixed(4)}/hr`,
    );
    costEventTrail.push(
      sqlServerBilled
        ? `[License] SQL Server: $${lic.sqlServerPerVCpuHourUSD}/vCPU-hr × ${lic.sqlServerBillableVCpu} vCPU (min ${SQL_SERVER_MIN_LICENSED_VCPU} licensed cores) = $${lic.sqlServerHourlyUSD.toFixed(4)}/hr`
        : '[License] SQL Server: not billed by AWS — the customer supplies the license (BYOM / Developer Edition), so the per-core licensing minimum does not apply.',
    );
    costEventTrail.push(
      `[License] Combined license: $${lic.totalHourlyUSD.toFixed(4)}/hr × ${HOURS_PER_YEAR} hrs/year = $${licenseYearlyUSD.toFixed(2)}/year (added to every pricing scenario)`,
    );
  }

  // Storage cost calculation with detailed trail
  let storageYearlyCost = 0;
  if (storageInput && pricing.storagePricing) {
    storageYearlyCost = computeStorageYearlyCost(
      storageInput,
      pricing.storagePricing,
      engine,
      costEventTrail,
      `Storage Cost${requireMultiAZ ? ' - Multi-AZ' : ''}`,
    );
    costEventTrail.push(
      `[Storage Cost${requireMultiAZ ? ' - Multi-AZ' : ''}] Total yearly storage cost: $${storageYearlyCost.toFixed(2)}/year`,
    );
  } else {
    costEventTrail.push(
      '[Storage Cost] No storage input or storage pricing rates available, storage cost = $0',
    );
  }

  // Read-replica cost — per-replica (compute + storage + license, Single-AZ)
  // × count. Added to EVERY pricing scenario, since replicas run continuously
  // regardless of the master's RI/SP commitment.
  const readReplicaYearlyUSD = computeReadReplicaYearlyCost(
    readReplica,
    engine,
    costEventTrail,
  );

  // Suffix appended to each scenario's trail line when an unbundled license
  // fee is folded in, so the breakdown stays auditable.
  const licenseTrailSuffix =
    licenseYearlyUSD > 0 ? ` + $${licenseYearlyUSD.toFixed(2)} license` : '';
  // Suffix appended when a read-replica cost is folded in.
  const replicaTrailSuffix =
    readReplicaYearlyUSD > 0
      ? ` + $${readReplicaYearlyUSD.toFixed(2)} read replica`
      : '';

  // On-demand cost
  const recPricingYearlyUSD =
    pricing.onDemandHourlyUSD * HOURS_PER_YEAR +
    storageYearlyCost +
    licenseYearlyUSD +
    readReplicaYearlyUSD;
  const onDemandLabel = requireMultiAZ
    ? '[On-Demand - Multi-AZ (2 instances)]'
    : '[On-Demand]';
  costEventTrail.push(
    `${onDemandLabel} $${pricing.onDemandHourlyUSD}/hr × ${HOURS_PER_YEAR} hrs/year + $${storageYearlyCost.toFixed(2)} storage${licenseTrailSuffix}${replicaTrailSuffix} = $${recPricingYearlyUSD.toFixed(2)}/year`,
  );

  const ri1yrLabel = requireMultiAZ
    ? '[RI 1yr Full Upfront - Multi-AZ (2 instances)]'
    : '[RI 1yr Full Upfront]';
  const ri3yrLabel = requireMultiAZ
    ? '[RI 3yr Full Upfront - Multi-AZ (2 instances)]'
    : '[RI 3yr Full Upfront]';
  const ri3yrPartialLabel = requireMultiAZ
    ? '[RI 3yr Partial Upfront - Multi-AZ (2 instances)]'
    : '[RI 3yr Partial Upfront]';
  const ri3yrPartialRecurringLabel = requireMultiAZ
    ? '[RI 3yr Partial Upfront Recurring Only - Multi-AZ (2 instances)]'
    : '[RI 3yr Partial Upfront Recurring Only]';
  // 1yr full upfront
  let recPricingRi1yrFullUpfrontYearlyUSD: number | undefined;
  if (pricing.ri1yrFullUpfront) {
    recPricingRi1yrFullUpfrontYearlyUSD =
      pricing.ri1yrFullUpfront.upfrontUSD +
      storageYearlyCost +
      licenseYearlyUSD +
      readReplicaYearlyUSD;
    costEventTrail.push(
      `${ri1yrLabel} $${pricing.ri1yrFullUpfront.upfrontUSD} upfront + $${storageYearlyCost.toFixed(2)} storage${licenseTrailSuffix}${replicaTrailSuffix} = $${recPricingRi1yrFullUpfrontYearlyUSD.toFixed(2)}/year`,
    );
  }

  // 3yr full upfront
  let recPricingRi3yrFullUpfrontYearlyUSD: number | undefined;
  if (pricing.ri3yrFullUpfront) {
    recPricingRi3yrFullUpfrontYearlyUSD =
      pricing.ri3yrFullUpfront.upfrontUSD / 3 +
      storageYearlyCost +
      licenseYearlyUSD +
      readReplicaYearlyUSD;
    costEventTrail.push(
      `${ri3yrLabel} $${pricing.ri3yrFullUpfront.upfrontUSD} upfront / 3 years + $${storageYearlyCost.toFixed(2)} storage${licenseTrailSuffix}${replicaTrailSuffix} = $${recPricingRi3yrFullUpfrontYearlyUSD.toFixed(2)}/year`,
    );
  }

  // 3yr partial upfront (total)
  let recPricingRi3yrPartialUpfrontYearlyUSD: number | undefined;
  let recPricingRi3yrPartialUpfrontRecurringYearlyUSD: number | undefined;
  if (pricing.ri3yrPartialUpfront) {
    const upfrontPerYear = pricing.ri3yrPartialUpfront.upfrontUSD / 3;
    const recurringPerYear =
      pricing.ri3yrPartialUpfront.hourlyUSD * HOURS_PER_YEAR;
    recPricingRi3yrPartialUpfrontYearlyUSD =
      upfrontPerYear +
      recurringPerYear +
      storageYearlyCost +
      licenseYearlyUSD +
      readReplicaYearlyUSD;
    recPricingRi3yrPartialUpfrontRecurringYearlyUSD =
      recurringPerYear +
      storageYearlyCost +
      licenseYearlyUSD +
      readReplicaYearlyUSD;
    costEventTrail.push(
      `${ri3yrPartialLabel} $${pricing.ri3yrPartialUpfront.upfrontUSD} upfront / 3 years + $${pricing.ri3yrPartialUpfront.hourlyUSD}/hr × ${HOURS_PER_YEAR} hrs/year + $${storageYearlyCost.toFixed(2)} storage${licenseTrailSuffix}${replicaTrailSuffix} = $${recPricingRi3yrPartialUpfrontYearlyUSD.toFixed(2)}/year`,
    );
    costEventTrail.push(
      `${ri3yrPartialRecurringLabel} $${pricing.ri3yrPartialUpfront.hourlyUSD}/hr × ${HOURS_PER_YEAR} hrs/year + $${storageYearlyCost.toFixed(2)} storage${licenseTrailSuffix}${replicaTrailSuffix} = $${recPricingRi3yrPartialUpfrontRecurringYearlyUSD.toFixed(2)}/year`,
    );
  }

  // RDS Database Savings Plan (1yr, No Upfront). The SP rate replaces the
  // On-Demand instance rate for the committed compute usage; storage is billed
  // separately at on-demand, and — like the RI scenarios — the unbundled
  // SQL Server license fee is NOT covered by the plan and is added on top.
  let recPricingSavingsPlan1yrYearlyUSD: number | undefined;
  if (pricing.savingsPlanHourlyUSD !== undefined) {
    recPricingSavingsPlan1yrYearlyUSD =
      pricing.savingsPlanHourlyUSD * HOURS_PER_YEAR +
      storageYearlyCost +
      licenseYearlyUSD +
      readReplicaYearlyUSD;
    const spLabel = requireMultiAZ
      ? '[Savings Plan 1yr No Upfront - Multi-AZ (2 instances)]'
      : '[Savings Plan 1yr No Upfront]';
    costEventTrail.push(
      `${spLabel} $${pricing.savingsPlanHourlyUSD}/hr × ${HOURS_PER_YEAR} hrs/year + $${storageYearlyCost.toFixed(2)} storage${licenseTrailSuffix}${replicaTrailSuffix} = $${recPricingSavingsPlan1yrYearlyUSD.toFixed(2)}/year`,
    );
  } else if (pricing.savingsPlanEligible) {
    // The instance was eligible for a Database Savings Plan but no rate was
    // applied. Surface WHY explicitly instead of silently omitting the scenario
    // — a failed/denied API call (most often a missing
    // savingsplans:DescribeSavingsPlansOfferingRates IAM permission) is an
    // operational problem, whereas a genuinely unpublished rate is not.
    if (pricing.savingsPlanUnavailableReason) {
      const { name, message } = pricing.savingsPlanUnavailableReason;
      costEventTrail.push(
        `[Savings Plan 1yr No Upfront] Unavailable — could not query the Savings Plans API (${name}: ${message}). Savings Plan cost omitted; check the savingsplans:DescribeSavingsPlansOfferingRates IAM permission.`,
      );
    } else {
      costEventTrail.push(
        `[Savings Plan 1yr No Upfront] No Database Savings Plan rate is published for ${sizing.instanceType} (${engine === 'oracle' ? 'Oracle' : 'SQL Server'}); Savings Plan cost omitted.`,
      );
    }
  }

  return {
    recPricingYearlyUSD,
    recPricingRi1yrFullUpfrontYearlyUSD,
    recPricingRi3yrFullUpfrontYearlyUSD,
    recPricingRi3yrPartialUpfrontYearlyUSD,
    recPricingRi3yrPartialUpfrontRecurringYearlyUSD,
    recPricingSavingsPlan1yrYearlyUSD,
    recStorageYearlyUSD: storageYearlyCost || undefined,
    recLicenseYearlyUSD: licenseYearlyUSD || undefined,
    recReadReplicaYearlyUSD: readReplicaYearlyUSD || undefined,
    // Whether the recommended SQL Server instance uses unbundled licensing
    // (License Included but SQL/Windows billed separately per vCPU-hour). This is
    // the AWS Pricing Calculator's "Unbundled Licensing" flag; only meaningful for
    // SQL Server. Undefined for bundled/BYO and for Oracle.
    recUnbundledLicensing: pricing.unbundledLicensing || undefined,
    costEventTrail,
  };
}

/**
 * Load the latest revision for a migration within the given scope.
 * Throws NOT_FOUND if no scoped revisions exist yet.
 */
async function loadLatestRevisionInScope(
  migrationId: string,
  scope: string | undefined,
): Promise<IInventoryData> {
  const revision = await findLatestRevisionInScope(migrationId, scope);
  if (!revision) {
    throw new TRPCError({
      code: 'NOT_FOUND',
      message: `No inventory revisions found for migration ${migrationId} in scope ${scope ?? '(root)'}`,
    });
  }
  return revision;
}

/**
 * Map an IInventoryRecord into the UtilisationMetrics shape expected by the
 * oracle assessment workflow.
 */
function buildUtilisationMetrics(
  record: IInventoryRecord,
): OracleUtilisationMetrics {
  return {
    database: {
      cpu: { average: record.dbCpuAvgP99 ?? 0, max: record.dbCpuMaxP90 ?? 0 },
      memory: { sgaAndPga: record.sgaPgaTotalGb },
      iops: {
        average: record.dbIopsAvgP99 ?? 0,
        max: record.dbIopsMaxP50 ?? 0,
      },
      storage: {
        allocated: record.storageAllocatedGb,
        used: record.storageUsedGb,
      },
      throughput: {
        average: record.dbThroughputAvgP99 ?? 0,
        max: record.dbThroughputMaxP50 ?? 0,
      },
    },
    instance: {
      vCPUCount: record.clusterVcpuCount,
      cpu: { average: record.clusterCpuAvgP99, max: record.clusterCpuMaxP90 },
      memory: {
        total: record.clusterTotalMemoryGb,
        free: record.clusterFreeMemoryGb,
      },
      totalStorage: record.clusterTotalStorageGb,
      nodes: record.nodeCount,
      iops: {
        average: record.clusterIopsAvgP99,
        max: record.clusterIopsMaxP50,
      },
      throughput: {
        average: record.clusterThroughputAvgP99,
        max: record.clusterThroughputMaxP50,
      },
      // Whether the SOURCE runs RAC, read from its collected feature usage —
      // it decides how the source's SGA+PGA figure is spread over its nodes.
      racCluster: usesRacFeature(record.featureUsage),
    },
  };
}

/**
 * Map an IInventoryRecord to the OracleAssessmentInput + OracleAssessmentQuestionnaires
 * shapes, call getOracleAssessment, and translate the result into assessmentStatus/Reason.
 *
 * Exported for the tests that cover this mapping — a field read from the wrong
 * side of it (the source's own RAC usage where the target's RAC requirement
 * belongs, say) assesses every database wrongly and is invisible from here.
 */
export async function assessOracleRecord(
  record: IInventoryRecord,
  overrides?: RecommendationOverrides,
): Promise<Partial<IInventoryRecord>> {
  const utilisationMetrics = buildUtilisationMetrics(record);

  const input: OracleAssessmentInput = {
    databaseVersion: record.dbEngineVersion,
    databaseEdition: record.dbEngineEdition,
    featureUsage: record.featureUsage ?? [],
    sourcePlatform: 'linux', // default; not captured in CSV
    utilisationMetrics,
  };

  const questionnaires: OracleAssessmentQuestionnaires = {
    isIsvCotsApplication: record.isIsvCotsApplication ?? false,
    isCompatibleWithMinimumVersion:
      record.isCompatibleWithMinimumVersion ?? false,
    isCOTSApplicationCompatibleWithMinimumSupportedVersion:
      record.isCOTSApplicationCompatibleWithMinimumSupportedVersion ?? false,
    osLevelAccessRequired: record.osLevelAccessRequired ?? false,
    systemAccessRequired: record.systemAccessRequired ?? false,
    preferLicenseIncluded: record.preferLicenseIncluded ?? false,
    optimiseForLicense: record.optimiseForLicense ?? false,
    isReadReplicaRequired: record.isReadReplicaRequired ?? false,
    readReplicaCount: record.readReplicaCount ?? 0,
    preferEnterpriseEdition: record.preferEnterpriseEdition ?? false,
    // In the migration schemas only, as the Hybrid lock counts them
    // (oracle-execution-settings-rules.ts), so the two never disagree.
    allTableHavePK: scopedTablesWithoutPk(record) === 0,
    tablesWithoutPK: scopedTablesWithoutPk(record),
    minimalCutoverDowntimeRequired:
      record.minimalCutoverDowntimeRequired ?? false,
    preferGoldenGate: record.preferGoldenGate ?? false,
    // Unanswered means "this inventory predates the question", not "No" — so
    // assume the target keeps what the source runs, exactly as upload does
    // (ORACLE_QUESTIONNAIRE_DEFAULTS). Falling back to a flat `false` here
    // would quietly turn a stored RAC database's specialist referral into an
    // RDS recommendation the first time it was re-assessed after an upgrade.
    racRequired: record.racRequired ?? usesRacFeature(record.featureUsage),
    requireMultiAZ: record.requireMultiAZ ?? false,
    targetAWSRegion: record.targetAWSRegion,
    environment: record.environment,
    cutoverWindowMinutes: record.cutoverWindowMinutes,
    routeBCostThresholdUsd: record.routeBCostThresholdUsd,
    routeBRetentionMonths: record.routeBRetentionMonths,
  };

  const result = await getOracleAssessment(input, questionnaires, overrides);

  if (result.error) {
    return {
      assessmentStatus: 'failure',
      assessmentErrorCode: result.error.code,
      assessmentStatusReason: `${result.error.message} (Phase: ${result.error.phase})`,
      assessmentEventTrail: result.eventTrail,
    };
  }

  if (
    result.edition &&
    result.migration &&
    result.sizing &&
    result.target &&
    result.versionUpgrade
  ) {
    const { costEventTrail, ...costEstimates } = computeInstanceCostEstimates(
      result.sizing,
      {
        storageType: result.sizing.recStorageType ?? 'gp3',
        storageSizeGB: result.sizing.recStorageSizeGB ?? 0,
        provisionedIOPS: result.sizing.recProvisionedIOPS,
        provisionedThroughputMiBps: result.sizing.recProvisionedThroughputMiBps,
      },
      record.requireMultiAZ ?? false,
      'oracle',
      result.readReplica,
    );

    return {
      assessmentStatus: 'success',
      assessmentStatusReason: '',
      assessmentErrorCode: undefined,
      assessmentEventTrail: [...result.eventTrail, ...costEventTrail],
      recTargetPlatform: result.target.target,
      recLicenseModel: result.target.licenseModel,
      recTargetVersion: result.versionUpgrade.target,
      recIsUpgradeRequired: result.versionUpgrade.isUpgradeRequired ?? false,
      recUpgradeNotes: result.versionUpgrade.upgradeNotes,
      recEdition: result.edition,
      recMigrationStrategy: result.migration,
      recRouteBStrandedGbPerDb: result.routeBCostProjection?.strandedGbPerDb,
      recRouteBProjectedCostUsd: result.routeBCostProjection?.projectedCostUsd,
      recRouteBExceedsCostThreshold:
        result.routeBCostProjection?.exceedsThreshold,
      recInstanceType: result.sizing?.instanceType,
      recReadReplicaInstanceType: result.readReplica?.instanceType,
      recReadReplicaCount: result.readReplica?.count ?? 0,
      recInstanceVcpu: result.sizing?.vCPU,
      recInstanceMemoryGib: result.sizing?.memoryGiB,
      recStorageType: result.sizing?.recStorageType,
      recStorageSizeGB: result.sizing?.recStorageSizeGB,
      recStorageIOPS: result.sizing?.recProvisionedIOPS,
      recStorageThroughputMiBps: result.sizing?.recProvisionedThroughputMiBps,
      recStorageVolumeCount: result.sizing?.recStorageVolumeCount,
      recStoragePerVolumeGiB: result.sizing?.recStoragePerVolumeGiB,
      recRequireMultiAZ: record.requireMultiAZ ?? false,
      ...costEstimates,
    };
  }

  return {
    assessmentStatus: 'failure',
    assessmentErrorCode: 'ASSESSMENT_INCOMPLETE',
    assessmentStatusReason:
      'Assessment completed but did not produce all required fields.',
    assessmentEventTrail: result.eventTrail,
  };
}

/**
 * Map an IInventoryRecord (with SQL Server passthrough fields) to the
 * SqlServerAssessmentInput + SqlServerAssessmentQuestionnaires shapes,
 * call getSqlServerAssessment, and translate the result.
 */
/**
 * Build the SQL Server `featureUsage` list from both the enterprise features
 * CSV column and the individual boolean feature-flag columns.
 *
 * Feature names emitted here MUST match the strings in
 * `sqlServerConfig.rdsUnsupportedFeatures` and `enterpriseLevelFeatures` so that
 * the target-selection (RDS-unsupported) and edition-downgrade (enterprise-only)
 * checks both pick up features flagged via individual boolean columns. Features
 * RDS provides itself are listed in `rdsManagedResiliencyFeatures` and ignored
 * by the edition decision, so mapping a column to one of those names records it
 * in the trail without constraining the recommendation.
 *
 * @returns the combined `featureUsage` list and the raw `enterpriseFeatures`
 *   parsed from the CSV column (used for downstream questionnaire heuristics).
 */
/**
 * Translate the SSRS / SSAS questionnaire answers into the BI-feature list the
 * SQL Server assessment consumes.
 *
 * Two consumers, two different bars:
 * - the BYOM gate rules a record out of BYOM if SSRS or SSAS is required at all
 *   (RDS offers neither under BYOM) — it reads the booleans directly;
 * - `sqlServerConfig.unsupportedBIFeatures` lists *combinations* RDS cannot
 *   serve at any license model, which route the record to a DB Specialist SA.
 *   Only the combinations derivable from the inventory are emitted here;
 *   version-dependent entries (e.g. 'SSAS on SQL 2022') depend on the
 *   recommended target version, which is decided inside the workflow.
 */
export function buildSqlServerBiFeatures(
  sqlRecord: ISqlServerInventoryRecord,
): string[] {
  const biFeatures: string[] = [];
  const requiresSSAS = sqlRecord.requiresSSAS ?? false;
  const requiresSSRS = sqlRecord.requiresSSRS ?? false;
  const requiresMultiAZ = sqlRecord.requireMultiAZ ?? false;
  const requiresReadReplica =
    sqlRecord.isReadReplicaRequired ?? sqlRecord.readOnlyReplica ?? false;

  if (requiresSSAS && requiresMultiAZ) biFeatures.push('SSAS on Multi-AZ');
  if (requiresSSRS && requiresReadReplica)
    biFeatures.push('SSRS with read replica');

  return biFeatures;
}

export function buildSqlServerFeatureUsage(
  sqlRecord: ISqlServerInventoryRecord,
): { featureUsage: string[]; enterpriseFeatures: string[] } {
  // NOTE: When records are loaded from a saved JSON revision the Zod
  // csvListSchema preprocess does not re-run, so the field may still be a
  // raw comma-separated string instead of an array at runtime.
  const rawFeatures: unknown = sqlRecord.enterpriseLevelFeatureUsed;
  const enterpriseFeatures: string[] = Array.isArray(rawFeatures)
    ? rawFeatures
    : typeof rawFeatures === 'string'
      ? rawFeatures
          .split(',')
          .map((s) => s.trim())
          .filter((s) => s) // remove falsy (empty) values
      : [];

  const featureUsage: string[] = [...enterpriseFeatures];

  const featureFlagMap: Array<[boolean | undefined, string]> = [
    // RDS-unsupported features
    [sqlRecord.bufferPoolExtension, 'Buffer pool extension'],
    [sqlRecord.dataQualityServices, 'Data Quality Services'],
    [sqlRecord.filestream, 'FILESTREAM'],
    [sqlRecord.fileTable, 'File tables'],
    [sqlRecord.rAndMachineLearning, 'Machine Learning and R Services'],
    [sqlRecord.policyBasedManagement, 'Policy-Based Management'],
    [sqlRecord.polyBase, 'Polybase'],
    [sqlRecord.replication, 'Replication'],
    [sqlRecord.serverSideTrigger, 'Server-level triggers'],
    [sqlRecord.serviceBrokerEndpoints, 'Service Broker endpoints'],
    [sqlRecord.stretchDb, 'Stretch database'],
    [sqlRecord.trustWorthyOn, 'TRUSTWORTHY database property'],
    [sqlRecord.tsqlEndpoints, 'T-SQL endpoints'],
    [
      sqlRecord.nonStandardExtendedProc,
      'Extended stored procedures, including xp_cmdshell',
    ],
    [sqlRecord.clrEnabled, 'CLR on SQL 2017 and newer version'],
    // Enterprise-only features (block downgrade to standard edition)
    [sqlRecord.resourceGovernor, 'Resource Governor'],
    // Source HA topology. Mapped so the edition decision can record it in the
    // trail, but named into `sqlServerConfig.rdsManagedResiliencyFeatures` — NOT
    // `enterpriseLevelFeatures` — because RDS builds Multi-AZ itself and offers
    // it on standard and web edition too. A genuine read-scale requirement is
    // carried by `isReadReplicaRequired` instead.
    [sqlRecord.alwaysOnAgEnabled, 'Always On Availability Groups'],
  ];

  for (const [flag, featureName] of featureFlagMap) {
    if (flag && !featureUsage.includes(featureName)) {
      featureUsage.push(featureName);
    }
  }

  return { featureUsage, enterpriseFeatures };
}

async function assessSqlServerRecord(
  record: IInventoryRecord,
  overrides?: RecommendationOverrides,
): Promise<Partial<IInventoryRecord>> {
  const sqlRecord = asSqlServerRecord(record);

  const utilisationMetrics: SqlServerUtilisationMetrics = {
    vCPUCount: sqlRecord.logicalCpuCount ?? 0,
    totalMemory: sqlRecord.maxMemorySettingsGb ?? 0,
    metrics: {
      cpu: { p95: (sqlRecord.cpu95Percentile ?? 0) / 100 },
      memory: {
        utilisationPercentage: (sqlRecord.serverMemoryUtilization ?? 0) / 100,
      },
      iops: {
        max: sqlRecord.maxTotalIops ?? 0,
        min: sqlRecord.minTotalIops ?? 0,
      },
      maxThroughput: sqlRecord.maxThroughputMb ?? 0,
      totalStorage: sqlRecord.totalStorageGb ?? 0,
    },
  };

  // Map edition to the format expected by the assessment workflow
  const edition = sqlRecord.sqlServerCurrentEdition ?? '';

  const { featureUsage, enterpriseFeatures } =
    buildSqlServerFeatureUsage(sqlRecord);

  const input: SqlServerAssessmentInput = {
    databaseVersion: sqlRecord.sqlServerCurrentVersion,
    databaseEdition: edition,
    featureUsage,
    // SSRS / SSAS are asked as discrete questionnaire booleans and mapped onto
    // the BI feature list the assessment consumes, so both the BYOM gate and
    // the unsupported-BI-feature check have real input.
    biFeatures: buildSqlServerBiFeatures(sqlRecord),
    utilisationMetrics,
  };

  const questionnaires: SqlServerAssessmentQuestionnaires = {
    isCOTSApplication: sqlRecord.isCOTSApplication ?? false,
    isCompatibleWithMinimumVersion:
      sqlRecord.isCompatibleWithMinimumVersion ?? true,
    isCOTSApplicationCompatibleWithMinimumSupportedVersion:
      sqlRecord.isCOTSApplicationCompatibleWithMinimumSupportedVersion ?? false,
    osLevelAccessRequired: sqlRecord.osLevelAccessRequired ?? false,
    systemAccessRequired: sqlRecord.systemAccessRequired ?? false,
    softwareAssuranceAvailable: sqlRecord.softwareAssuranceAvailable ?? false,
    requiresSSRS: sqlRecord.requiresSSRS ?? false,
    requiresSSAS: sqlRecord.requiresSSAS ?? false,
    isReadReplicaRequired:
      sqlRecord.isReadReplicaRequired ?? sqlRecord.readOnlyReplica ?? false,
    readReplicaCount: sqlRecord.readReplicaCount ?? 0,
    isRebuildingIndexesOnlineRequired:
      sqlRecord.isRebuildingIndexesOnlineRequired ??
      sqlRecord.onlineIndexes ??
      false,
    isUpgradeTo2019OrNewerPlanned:
      sqlRecord.isUpgradeTo2019OrNewerPlanned ?? false,
    allTableHavePK: sqlRecord.allTableHavePK ?? true,
    usesSparseColumns: sqlRecord.usesSparseColumns ?? false,
    usesComputedColumns: sqlRecord.usesComputedColumns ?? false,
    usesTemporalTables: sqlRecord.usesTemporalTables ?? false,
    usesColumnLevelEncryption: sqlRecord.usesColumnLevelEncryption ?? false,
    usesClusteredColumnStoreIndex: enterpriseFeatures.some((f) =>
      /columnstore/i.test(f),
    ),
    usesMemoryOptimizedTables:
      sqlRecord.usesMemoryOptimizedTables ??
      enterpriseFeatures.some((f) => /InMemoryOLTP/i.test(f)),
    usesDelayedDurability: sqlRecord.usesDelayedDurability ?? false,
    minimalCutoverDowntimeRequired:
      sqlRecord.minimalCutoverDowntimeRequired ?? false,
    requireMultiAZ: sqlRecord.requireMultiAZ ?? false,
    targetAWSRegion: sqlRecord.targetAWSRegion ?? 'us-east-1',
    environment: sqlRecord.environment,
    optimiseForLicense: record.optimiseForLicense ?? false,
  };

  const result = await getSqlServerAssessment(input, questionnaires, overrides);

  if (result.error) {
    return {
      assessmentStatus: 'failure',
      assessmentErrorCode: result.error.code,
      assessmentStatusReason: `${result.error.message} (Phase: ${result.error.phase})`,
      assessmentEventTrail: result.eventTrail,
    };
  }

  if (
    result.edition &&
    result.migration &&
    result.sizing &&
    result.target &&
    result.versionUpgrade
  ) {
    const { costEventTrail, ...costEstimates } = computeInstanceCostEstimates(
      result.sizing,
      {
        storageType: result.sizing.recStorageType ?? 'gp3',
        storageSizeGB: result.sizing.recStorageSizeGB ?? 0,
        provisionedIOPS: result.sizing.recProvisionedIOPS,
        provisionedThroughputMiBps: result.sizing.recProvisionedThroughputMiBps,
      },
      sqlRecord.requireMultiAZ ?? false,
      'sqlserver',
      result.readReplica,
    );

    return {
      assessmentStatus: 'success',
      assessmentStatusReason: '',
      assessmentErrorCode: undefined,
      assessmentEventTrail: [...result.eventTrail, ...costEventTrail],
      recTargetPlatform: result.target.target,
      recLicenseModel: result.target.licenseModel,
      recTargetVersion: result.versionUpgrade.target,
      recIsUpgradeRequired: result.versionUpgrade.isUpgradeRequired ?? false,
      recUpgradeNotes: result.versionUpgrade.upgradeNotes,
      recEdition: result.edition,
      recMigrationStrategy: result.migration,
      recInstanceType: result.sizing?.instanceType,
      recReadReplicaInstanceType: result.readReplica?.instanceType,
      recReadReplicaCount: result.readReplica?.count ?? 0,
      recInstanceVcpu: result.sizing?.vCPU,
      recInstanceMemoryGib: result.sizing?.memoryGiB,
      recStorageType: result.sizing?.recStorageType,
      recStorageSizeGB: result.sizing?.recStorageSizeGB,
      recStorageIOPS: result.sizing?.recProvisionedIOPS,
      recStorageThroughputMiBps: result.sizing?.recProvisionedThroughputMiBps,
      recStorageVolumeCount: result.sizing?.recStorageVolumeCount,
      recStoragePerVolumeGiB: result.sizing?.recStoragePerVolumeGiB,
      recRequireMultiAZ: sqlRecord.requireMultiAZ ?? false,
      ...costEstimates,
    };
  }

  return {
    assessmentStatus: 'failure',
    assessmentErrorCode: 'ASSESSMENT_INCOMPLETE',
    assessmentStatusReason:
      'Assessment completed but did not produce all required fields.',
    assessmentEventTrail: result.eventTrail,
  };
}

/**
 * The target region an inventory record is actually assessed against. Mirrors
 * the per-engine defaulting applied when building the assessment input: SQL
 * Server falls back to `us-east-1` when unset, Oracle uses the value as-is.
 */
function effectiveTargetRegion(record: IInventoryRecord): string {
  const engine = record.sourceEngine ?? 'oracle';
  if (engine === 'sqlserver') {
    return record.targetAWSRegion ?? 'us-east-1';
  }
  return record.targetAWSRegion;
}

/**
 * Assess a single inventory record by dispatching to the appropriate
 * engine-specific assessment workflow based on sourceEngine.
 */
async function assessRecord(
  record: IInventoryRecord,
  overrides?: RecommendationOverrides,
): Promise<Partial<IInventoryRecord>> {
  try {
    const engine = record.sourceEngine ?? 'oracle';
    if (engine === 'sqlserver') {
      return await assessSqlServerRecord(record, overrides);
    }
    return await assessOracleRecord(record, overrides);
  } catch (error) {
    const message = errorMessage(error);
    return {
      assessmentStatus: 'failure',
      assessmentErrorCode: 'UNKNOWN_ERROR',
      assessmentStatusReason: message,
      assessmentEventTrail: [],
    };
  }
}

/**
 * Run the assessment logic:
 * 1. Sleep for 10 seconds, updating progress each second
 * 2. Load the latest inventory revision
 * 3. Assess each record in parallel based on table count
 * 4. Save a new revision with assessment columns populated
 * 5. Call back to MAT with the result
 */
async function runAssessment(
  token: string,
  migrationId: string,
  callback: string,
  activityId: string | undefined,
): Promise<void> {
  const scope = deriveInventoryScope(activityId);
  const startTime = Date.now();
  let progressInterval: NodeJS.Timeout | undefined;

  try {
    // Update task state to running
    const taskState = await readTaskState(token);
    taskState.status = 'running';
    taskState.progress = 0;
    await writeTaskState(token, taskState);

    console.log(
      `[Assessment] Starting assessment for migration ${migrationId}...`,
    );

    // Start progress update interval
    progressInterval = setInterval(async () => {
      try {
        const elapsed = Date.now() - startTime;
        const progress = Math.min(
          Math.round((elapsed / ASSESSMENT_DELAY_MS) * 100),
          99,
        );

        const currentState = await readTaskState(token);
        currentState.progress = progress;
        await writeTaskState(token, currentState);
      } catch (err) {
        console.warn(
          `[Assessment] Error updating progress for token ${token}:`,
          err,
        );
      }
    }, PROGRESS_INTERVAL_MS);

    // Load the latest inventory revision for this sub-workflow's scope
    const latestRevision = await loadLatestRevisionInScope(migrationId, scope);

    console.log(
      `[Assessment] Running assessment for inventory revision: ${latestRevision.revisionId}`,
    );

    // Determine which recommendation fields were manually overridden in a
    // previous review, scoped to this sub-workflow. These are fed back into the
    // assessment chain as fixed inputs (manual overrides). On a first pass the
    // history contains no manual rec edits, so this map is empty and behaviour
    // is identical to a clean assessment.
    const fullHistory = await loadRevisionHistory(migrationId);
    const scopedHistory: IRevisionHistory = {
      ...fullHistory,
      entries: fullHistory.entries.filter((e) => e.activityId === scope),
    };
    const overridesByDbId = findActiveManualOverrides(scopedHistory);

    // Validate target regions up front, before the per-record assessment. This
    // fails fast (and with an actionable message) for typo'd or not-opted-in
    // regions instead of letting every record blow up identically on an opaque
    // AWS SDK error deep inside the sizing calls.
    const regionErrors = await validateRegions(
      latestRevision.records
        .filter((record) => record.included !== false)
        .map(effectiveTargetRegion),
    );

    // Assess records with bounded concurrency (skip excluded records). A small
    // pool caps simultaneous credential resolution + RDS/EC2 calls so a large
    // inventory doesn't throttle IMDS into spurious credential failures.
    const sizedRecords: IInventoryRecord[] = await mapWithConcurrency(
      latestRevision.records,
      ASSESSMENT_CONCURRENCY,
      async (record) => {
        // Skip excluded records — preserve them as-is without assessment
        if (record.included === false) {
          return record;
        }
        // Short-circuit records whose target region failed validation.
        const regionError = regionErrors.get(effectiveTargetRegion(record));
        if (regionError) {
          return {
            ...record,
            assessmentStatus: 'failure' as const,
            assessmentErrorCode: regionError.code,
            assessmentStatusReason: regionError.message,
            assessmentEventTrail: [],
          };
        }
        const overrides = buildRecommendationOverrides(
          record,
          overridesByDbId.get(record.dbIdentifier),
        );
        if (overrides) {
          console.log(
            `[Assessment] Record ${record.dbIdentifier} has manual recommendation overrides:`,
            JSON.stringify(overrides),
          );
        }
        const assessmentFields = await assessRecord(record, overrides);
        console.log('Assessing record', JSON.stringify(record));
        return { ...record, ...assessmentFields };
      },
    );

    // Labor cost (DBC calculator) — AWS deployments only. Runs once over the
    // whole fleet (batched per region) after the per-record sizing so the
    // recommended target is known; unavailable/failed → fields stay unset.
    const { records: assessedRecords, summary: laborSummary } =
      await enrichRecordsWithLaborCost(sizedRecords, migrationId);
    if (laborSummary.enabled) {
      console.log(
        `[Assessment] DBC labor cost: ${laborSummary.recordsPriced} record(s) priced, ${laborSummary.failedBatches}/${laborSummary.batches} request(s) failed`,
      );
    }

    // Stop progress interval and set to 100%
    if (progressInterval) {
      clearInterval(progressInterval);
      progressInterval = undefined;
    }

    // Tally results after all assessments complete (skip excluded records)
    let successCount = 0;
    const failureCount: Record<string, number> = {};
    for (const record of assessedRecords) {
      if (record.included === false) continue; // excluded from assessment
      if (record.assessmentStatus === 'success') {
        successCount++;
      } else {
        // Count by error code when available, fall back to a generic key
        const errorKey = record.assessmentErrorCode || 'UNKNOWN_ERROR';
        failureCount[errorKey] = (failureCount[errorKey] || 0) + 1;
      }
    }

    // Save as a new revision with assessment results (scoped to this sub-workflow)
    const { revisionId } = await saveRevisionInScope(
      migrationId,
      assessedRecords,
      latestRevision.fileName,
      scope,
    );

    // Create revision history entry for assessment results
    const recordChanges: IRevisionMetadata['recordChanges'] = [];
    for (let i = 0; i < assessedRecords.length; i++) {
      const original = latestRevision.records[i];
      const assessed = assessedRecords[i];
      if (original && assessed) {
        const changes = computeFieldDiff(original, assessed);
        if (changes.length > 0) {
          recordChanges.push({
            recordIndex: i,
            dbIdentifier: assessed.dbIdentifier,
            changes,
          });
        }
      }
    }
    if (recordChanges.length > 0) {
      const metadata: IRevisionMetadata = {
        revisionId,
        timestamp: new Date().toISOString(),
        editSource: 'assessment',
        comment: 'Assessment results',
        recordChanges,
      };
      await appendScopedRevisionMetadata(migrationId, metadata, scope);
    }

    const totalFailures = Object.values(failureCount).reduce(
      (sum, n) => sum + n,
      0,
    );

    // Update task state to completed with 100% progress
    const completedState: IAssessmentTaskState = {
      migrationId,
      activityId,
      callback,
      createdAt: (await readTaskState(token)).createdAt,
      status: 'completed',
      progress: 100,
      inventoryRevisionId: revisionId,
      completedAt: new Date().toISOString(),
      totalRecords: assessedRecords.length,
      successCount,
      failureCountTotal: totalFailures,
      failureCount,
    };
    await writeTaskState(token, completedState);

    console.log(
      `[Assessment] Completed for migration ${migrationId}: ${successCount} success, ${totalFailures} failure (${JSON.stringify(failureCount)}) out of ${assessedRecords.length} records. New revision: ${revisionId}`,
    );

    // Push the assessed inventory to the platform. Per-item status: records that
    // assessed successfully become `assessed`; those that failed stay
    // `discovered` (still to be assessed), so a batch can be a mix of the two.
    const entities = await loadStageEntities(
      migrationId,
      revisionId,
      'discovered',
    );

    // Call back to MAT with success
    try {
      const response = await fetch(callback, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          token,
          status: 'success',
          output: {
            inventoryRevisionId: revisionId,
            totalRecords: assessedRecords.length,
            successCount,
            failureCountTotal: totalFailures,
            failureCount,
            entities,
          },
        }),
      });

      if (!response.ok) {
        console.error(
          `[Assessment] Callback failed for token ${token}: ${response.status} ${response.statusText}`,
        );
      } else {
        console.log(`[Assessment] Callback successful for token ${token}`);
      }
    } catch (error) {
      console.error(`[Assessment] Callback error for token ${token}:`, error);
    }
  } catch (error) {
    console.error(
      `[Assessment] Error during assessment for token ${token}:`,
      error,
    );

    // Stop progress interval on error
    if (progressInterval) {
      clearInterval(progressInterval);
    }

    // Update task state to failed
    try {
      const taskState = await readTaskState(token);
      taskState.status = 'failed';
      taskState.progress = 0;
      await writeTaskState(token, taskState);
    } catch {
      // Best effort state update
    }

    // Call back to MAT with failure
    try {
      await fetch(callback, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          token,
          status: 'failure',
          error: {
            code: 'ASSESSMENT_FAILED',
            message:
              error instanceof Error ? error.message : 'Assessment failed',
            timestamp: new Date().toISOString(),
          },
        }),
      });
    } catch (callbackError) {
      console.error(
        `[Assessment] Failed to send failure callback for token ${token}:`,
        callbackError,
      );
    }
  }
}

/**
 * assessment - Async task initiator.
 * Stores task state, starts the assessment in the background, and returns immediately.
 * After a 10-second delay, evaluates each inventory record's table count in parallel and
 * populates assessmentStatus and assessmentStatusReason columns.
 */
export const assessment = publicProcedure
  .input(AssessmentInputSchema)
  .mutation(async (opts) => {
    const { token, callback, migrationId, activityId } = opts.input;

    await ensureTasksDir();

    const taskState: IAssessmentTaskState = {
      migrationId,
      activityId,
      callback,
      createdAt: new Date().toISOString(),
      status: 'pending',
      progress: 0,
    };

    await writeTaskState(token, taskState);

    console.log(
      `[Assessment] Created async task ${token} for migration ${migrationId}, activity ${activityId}`,
    );

    // Start the assessment in the background (don't await)
    runAssessment(token, migrationId, callback, activityId);

    // Async tasks return immediately per MAT spec
    return {};
  });

/**
 * Get the current state of an assessment task.
 */
export const getAssessmentState = publicProcedure
  .meta({
    mcp: {
      enabled: true,
      name: 'get_assessment_state',
      description:
        'Get the current state of an assessment task by its token. Returns status, migration ID, and assessment results.',
    },
  })
  .input(TaskTokenInputSchema)
  .output(AssessmentTaskStateSchema)
  .query(async (opts) => {
    const { token } = opts.input;

    try {
      return await readTaskState(token);
    } catch {
      throw new TRPCError({
        code: 'NOT_FOUND',
        message: `Assessment task not found for token: ${token}`,
      });
    }
  });

/**
 * assessmentProgress - tRPC subscription that yields progress updates.
 * Polls the task state file every second and yields the current progress.
 * Completes when the task reaches a terminal state (completed or failed).
 */
export const assessmentProgress = publicProcedure
  .input(TaskTokenInputSchema)
  .subscription(async function* (opts) {
    const { token } = opts.input;

    while (true) {
      let state: IAssessmentTaskState;
      try {
        state = await readTaskState(token);
      } catch {
        // Task not found yet, yield pending state
        yield {
          status: 'pending' as const,
          progress: 0,
        };
        await new Promise((resolve) =>
          setTimeout(resolve, PROGRESS_INTERVAL_MS),
        );
        continue;
      }

      const update: IAssessmentProgressUpdate = {
        status: state.status,
        progress: state.progress ?? 0,
        totalRecords: state.totalRecords,
        successCount: state.successCount,
        failureCountTotal: state.failureCountTotal,
        failureCount: state.failureCount,
        inventoryRevisionId: state.inventoryRevisionId,
      };

      yield update;

      // If terminal state, stop the subscription
      if (state.status === 'completed' || state.status === 'failed') {
        return;
      }

      // Wait before polling again
      await sleep(PROGRESS_INTERVAL_MS);
    }
  });
