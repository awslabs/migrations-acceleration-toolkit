/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
/**
 * Build a public AWS Pricing Calculator (calculator.aws) estimate document from a
 * MAT assessment recommendation, so the user can open the recommended RDS target
 * in the calculator and interactively tweak it.
 *
 * This lives in the engine backend (not the pilet) so the mapping — which reuses
 * the assessment's own `rec*` fields and calculator-compatible label strings — has
 * a single source of truth and is exercised by server-side tests. It is exposed to
 * the pilet via the `reviewAssessment.getPricingCalculatorEstimate` tRPC query; the
 * browser performs the actual `saveAs` POST so MAT servers never talk to
 * calculator.aws.
 *
 * IMPORTANT — privacy: this document is POSTed to a public AWS server. Only fields
 * relevant to RDS sizing/cost are included. Customer-specific data (database name,
 * cluster name, environment, tags, annotations, descriptions) is NEVER included.
 *
 * The schema shape was reverse-engineered from the live calculator (the "Share"
 * feature). It is undocumented and versioned; see
 * `.claude/tasks/aws-pricing-calculator-prefill/SCHEMA-FINDINGS.md`.
 */

import { randomUUID } from 'node:crypto';
import type { IInventoryRecord } from '../schema/inventory.js';
import {
  isRdsLicenseModel,
  narrowLicenseModelForEngine,
  normalizeTargetPlatform,
} from '../assessment-workflows/types.js';
import {
  fallbackCalculatorConfig,
  type EngineKey,
  type ResolvedCalculatorConfig,
  type ServiceSchema,
} from './calculator-config.js';

function engineOf(record: IInventoryRecord): EngineKey {
  return record.sourceEngine === 'sqlserver' ? 'sqlserver' : 'oracle';
}

// ─── Value maps (calculator label strings — must match the calculator exactly) ───

/** One calculator form field value (optionally with a unit selector). */
type ComponentValue = { value: string; unit?: string };

/** recStorageType → the value the calculator stores for the storageType dropdown. */
const STORAGE_TYPE_VALUE: Record<string, string> = {
  gp2: 'General Purpose',
  gp3: 'General Purpose-GP3',
  io1: 'Provisioned IOPS',
  io2: 'Provisioned IOPS-IO2',
};
const DEFAULT_STORAGE_TYPE_VALUE = 'General Purpose-GP3';

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

/**
 * Storage types other than gp2 require extra `calculationComponents` inputs; if
 * they are omitted the calculator's storage math evaluates against `undefined`
 * and the on-"Update estimate" recompute produces a wrong (often negative)
 * total. Populate the fields the selected storage type needs, mapping MAT's
 * provisioned values where present and falling back to the engine's baseline
 * (the min, which is the free-tier baseline). The bounds come from the resolved
 * service schema (calculator form-data), which is engine-specific for gp3.
 * gp2 needs nothing extra.
 */
function storageComponents(
  schema: ServiceSchema,
  recStorageType: string | undefined,
  recStorageIOPS: number | undefined,
  recStorageThroughputMiBps: number | undefined,
): Record<string, ComponentValue> {
  switch (recStorageType) {
    case 'gp3': {
      const iops = clamp(
        Math.round(recStorageIOPS ?? schema.gp3IopsMin),
        schema.gp3IopsMin,
        schema.gp3IopsMax,
      );
      const throughput = clamp(
        Math.round(recStorageThroughputMiBps ?? schema.gp3ThroughputMin),
        schema.gp3ThroughputMin,
        schema.gp3ThroughputMax,
      );
      return {
        gp3Iops: { value: String(iops) },
        gp3Throughput: { value: String(throughput), unit: 'mbps' },
      };
    }
    case 'io1':
      return {
        provisioningIOPS: {
          value: String(
            clamp(
              Math.round(recStorageIOPS ?? schema.ioIopsMin),
              schema.ioIopsMin,
              schema.ioIopsMax,
            ),
          ),
        },
      };
    case 'io2':
      return {
        provisionedIOPSIO2: {
          value: String(
            clamp(
              Math.round(recStorageIOPS ?? schema.ioIopsMin),
              schema.ioIopsMin,
              schema.ioIopsMax,
            ),
          ),
        },
      };
    default:
      return {};
  }
}

/** Deployment option label. */
function deploymentOption(requireMultiAZ: boolean | undefined): string {
  return requireMultiAZ ? 'Multi-AZ' : 'Single-AZ';
}

/**
 * License Model label, from the recommendation's `recLicenseModel`:
 *  - `li`   → License included
 *  - `byom` → Bring your own media (SQL Server)
 *  - `byol` → Bring your own license (engine-specific label)
 * These match the AWS pricing-dataset licenseModel strings (see
 * `pricingLicenseModel` in rds-client.ts). Records assessed before the
 * platform/license split carry the model inside `recTargetPlatform`, so that is
 * normalized as a fallback.
 */
function licenseModel(
  engine: EngineKey,
  recLicenseModel: string | undefined,
  recTargetPlatform: string | undefined,
): string {
  const normalized = normalizeTargetPlatform(recTargetPlatform ?? '');
  // `recLicenseModel` is free text in the record, so an empty string from a
  // cleared edit, or a near-miss like 'LI', must not win over the platform's
  // own license model — `??` would let both through. Anything that is not a
  // valid model is ignored in favour of the platform-derived value.
  const resolved = isRdsLicenseModel(recLicenseModel)
    ? recLicenseModel
    : normalized?.licenseModel;

  // Narrow to what this engine offers on this platform. Deliberately NOT a
  // blanket "no License Included off regular RDS": that rule is Oracle's (RDS
  // Custom for Oracle is BYOL-only), and applying it to SQL Server mispriced
  // the ordinary no-Software-Assurance recommendation — `rds-custom` + `li`,
  // which RDS Custom for SQL Server genuinely offers — as bring-your-own,
  // dropping the SQL Server licence from the estimate entirely.
  const narrowed =
    normalized && resolved
      ? narrowLicenseModelForEngine(
          engine === 'sqlserver' ? 'sqlserver' : 'oracle',
          normalized.target,
          resolved,
        )
      : resolved;

  if (narrowed === 'li') return 'License included';
  return engine === 'sqlserver'
    ? 'Bring your own media'
    : 'Bring your own license';
}

/**
 * Whether the recommended SQL Server instance uses unbundled licensing — i.e. the
 * calculator's "Unbundled Licensing" = TRUE. This is NOT derivable from the target
 * platform (a `License included` instance can be bundled OR unbundled depending on
 * the RDS generation): the assessment resolves it from the pricing dataset and
 * persists it as `recUnbundledLicensing`. Read that flag; default FALSE (bundled)
 * when unset. Only meaningful for SQL Server (the field is omitted for Oracle).
 */
function isUnbundled(record: IInventoryRecord): boolean {
  return (
    (record as { recUnbundledLicensing?: boolean }).recUnbundledLicensing ===
    true
  );
}

/** Database Edition label per engine (from the persisted `recEdition` slug). */
function databaseEdition(
  engine: EngineKey,
  recEdition: string | undefined,
): string {
  const e = (recEdition ?? '').toLowerCase();
  if (engine === 'sqlserver') {
    if (e.includes('enterprise')) return 'Enterprise';
    if (e.includes('standard')) return 'Standard';
    if (e.includes('web')) return 'Web';
    if (e.includes('developer')) return 'Enterprise Developer';
    return 'Enterprise'; // calculator default for SQL Server compute pricing
  }
  // Oracle
  if (e.includes('standard')) return 'Standard';
  return 'Enterprise';
}

// ─── Region code → display name (both are stored in the estimate blob) ───────────

/**
 * Region code → the display name the calculator expects. Sourced from the
 * calculator's own region list + pricing dataset. AWS DescribeRegions does not
 * return display names, so this static map has no backend origin. If a code is
 * missing we fall back to the raw code; the calculator still opens and recomputes
 * on Edit.
 */
export const REGION_DISPLAY_NAMES: Record<string, string> = {
  'us-east-1': 'US East (N. Virginia)',
  'us-east-2': 'US East (Ohio)',
  'us-west-1': 'US West (N. California)',
  'us-west-2': 'US West (Oregon)',
  'us-west-2-lax-1': 'US West (Los Angeles)',
  'af-south-1': 'Africa (Cape Town)',
  'ap-east-1': 'Asia Pacific (Hong Kong)',
  'ap-east-2': 'Asia Pacific (Taipei)',
  'ap-south-1': 'Asia Pacific (Mumbai)',
  'ap-south-2': 'Asia Pacific (Hyderabad)',
  'ap-southeast-1': 'Asia Pacific (Singapore)',
  'ap-southeast-2': 'Asia Pacific (Sydney)',
  'ap-southeast-3': 'Asia Pacific (Jakarta)',
  'ap-southeast-4': 'Asia Pacific (Melbourne)',
  'ap-southeast-5': 'Asia Pacific (Malaysia)',
  'ap-southeast-6': 'Asia Pacific (New Zealand)',
  'ap-southeast-7': 'Asia Pacific (Thailand)',
  'ap-northeast-1': 'Asia Pacific (Tokyo)',
  'ap-northeast-2': 'Asia Pacific (Seoul)',
  'ap-northeast-3': 'Asia Pacific (Osaka)',
  'ca-central-1': 'Canada (Central)',
  'ca-west-1': 'Canada West (Calgary)',
  'eu-central-1': 'EU (Frankfurt)',
  'eu-central-2': 'EU (Zurich)',
  'eu-west-1': 'EU (Ireland)',
  'eu-west-2': 'EU (London)',
  'eu-west-3': 'EU (Paris)',
  'eu-south-1': 'EU (Milan)',
  'eu-south-2': 'EU (Spain)',
  'eu-north-1': 'EU (Stockholm)',
  'il-central-1': 'Israel (Tel Aviv)',
  'me-south-1': 'Middle East (Bahrain)',
  'me-central-1': 'Middle East (UAE)',
  'sa-east-1': 'South America (Sao Paulo)',
  'mx-central-1': 'Mexico (Central)',
  'us-gov-west-1': 'AWS GovCloud (US)',
  'us-gov-east-1': 'AWS GovCloud (US-East)',
};

const DEFAULT_REGION_CODE = 'us-east-1';

/** Region code → calculator display name (falls back to the raw code). */
export function regionDisplayName(code: string): string {
  return REGION_DISPLAY_NAMES[code] ?? code;
}

/** Effective region code for a record (defaults when unset). */
export function effectiveRegionCode(record: IInventoryRecord): string {
  return record.targetAWSRegion?.trim() || DEFAULT_REGION_CODE;
}

// ─── Estimate document types ─────────────────────────────────────────────────────

export interface CalculatorEstimate {
  name: string;
  services: Record<string, unknown>;
  groups: Record<string, never>;
  groupSubtotal: { monthly: number; upfront: number };
  totalCost: { monthly: number; upfront: number };
  support: Record<string, never>;
  metaData: {
    locale: string;
    currency: string;
    createdOn: string;
    source: string;
  };
}

/** Base of the public calculator SPA. */
export const CALCULATOR_BASE_URL = 'https://calculator.aws';

/** URL that opens a saved estimate in the calculator. */
export function estimateUrl(id: string): string {
  return `${CALCULATOR_BASE_URL}/#/estimate?id=${id}`;
}

/** uuid v4 for the service key (unique within one estimate). */
function uuidV4(): string {
  return randomUUID();
}

// ─── Public API ────────────────────────────────────────────────────────────────

/** True when a record has enough recommendation data to build an estimate. */
export function hasRecommendation(record: IInventoryRecord): boolean {
  return !!record.recInstanceType && record.assessmentStatus === 'success';
}

/**
 * The calculator config-route slug for this record's engine. Uses the resolved
 * config when supplied, else the last-known-good fallback.
 */
export function calculatorServiceSlug(
  record: IInventoryRecord,
  config: ResolvedCalculatorConfig = fallbackCalculatorConfig(),
): string {
  return config.schema[engineOf(record)].slug;
}

/**
 * Build a single-instance-line estimate document for one recommendation record.
 *
 * `nowIso` must be supplied by the caller (the calculator requires
 * metaData.createdOn; passing it in keeps this function pure and unit-testable).
 * `config` supplies the calculator service schema (endpoints/version/bounds);
 * defaults to the last-known-good fallback so the function stays pure & testable
 * without a network fetch.
 *
 * Read replicas are added as additional instance lines when present.
 */
export function buildCalculatorEstimate(
  record: IInventoryRecord,
  nowIso: string,
  config: ResolvedCalculatorConfig = fallbackCalculatorConfig(),
  opts: { unbundledOverride?: boolean } = {},
): CalculatorEstimate {
  const engine = engineOf(record);
  const meta = config.schema[engine];

  const regionCode = effectiveRegionCode(record);
  const regionName = regionDisplayName(regionCode);

  const multiAz = deploymentOption(record.recRequireMultiAZ);
  const license = licenseModel(
    engine,
    record.recLicenseModel,
    record.recTargetPlatform,
  );
  const edition = databaseEdition(engine, record.recEdition);
  // Unbundled Licensing = TRUE is only valid for instance types the calculator
  // prices with separately-billed licensing; sending TRUE for a FALSE-only
  // instance makes the calculator reject the field. The caller resolves this
  // against the calculator's own data and passes `unbundledOverride`; when absent
  // we fall back to the raw assessment flag (used by pure unit tests).
  const unbundledDecision = opts.unbundledOverride ?? isUnbundled(record);
  const unbundled = unbundledDecision ? 'TRUE' : 'FALSE';

  // ── instance line(s): primary + read replicas ────────────────────────────────
  const rows: Record<string, ComponentValue | { value: unknown }>[] = [];

  const makeRow = (instanceType: string, nodes: number, deployment: string) => {
    const row: Record<string, ComponentValue | { value: unknown }> = {
      'Number of Nodes': { value: String(nodes) },
      'Instance Type': { value: instanceType },
      undefined: { value: { unit: '100', selectedId: '%Utilized/Month' } },
    };
    // Field order differs between engines but the calculator keys by name, not order.
    row['Deployment Option'] = { value: deployment };
    row['TermType'] = { value: 'OnDemand' };
    row['License Model'] = { value: license };
    row['Database Edition'] = { value: edition };
    if (meta.hasUnbundledLicensing) {
      row['Unbundled Licensing'] = { value: unbundled };
    }
    return row;
  };

  rows.push(makeRow(record.recInstanceType as string, 1, multiAz));

  const replicaCount = record.recReadReplicaCount ?? 0;
  const replicaType = record.recReadReplicaInstanceType;
  if (replicaCount > 0 && replicaType) {
    // Read replicas are always Single-AZ instances in the recommendation model.
    rows.push(makeRow(replicaType, replicaCount, 'Single-AZ'));
  }

  const storageType =
    STORAGE_TYPE_VALUE[record.recStorageType ?? ''] ??
    DEFAULT_STORAGE_TYPE_VALUE;
  const storageAmount = String(
    Math.max(0, Math.round(record.recStorageSizeGB ?? 0)),
  );

  const calculationComponents: Record<string, unknown> = {
    ...(meta.hasOptimizeCpu ? { optimize: { value: '0' } } : {}),
    createRDSProxy: { value: '0' },
    storageAmount: { value: storageAmount, unit: 'gb|NA' },
    DatabaseInsightsSelected: { value: '0' },
    retentionPeriod: { value: '0' },
    columnFormIPM: { value: rows },
    storageType: { value: storageType },
    // Storage-type-specific inputs (gp3 IOPS/throughput, io1/io2 IOPS). Omitting
    // these makes the calculator's on-"Update estimate" recompute produce a
    // wrong/negative total until the user opens Edit.
    ...storageComponents(
      meta,
      record.recStorageType,
      record.recStorageIOPS,
      record.recStorageThroughputMiBps,
    ),
  };

  // Display cost for the shared/read-only view, refined by the calculator on any
  // interaction ("Update estimate" / Edit). `recPricingYearlyUSD` is the
  // on-demand yearly cost and ALREADY includes storage (and license +
  // read-replica) — do NOT add `recStorageYearlyUSD` again or the total is
  // double-counted. This figure matches the calculator's own on-demand total.
  const yearly = record.recPricingYearlyUSD ?? 0;
  const monthly = yearly > 0 ? +(yearly / 12).toFixed(2) : 0;

  const serviceKey = `${meta.serviceCode}-${uuidV4()}`;

  const service = {
    calculationComponents,
    serviceCode: meta.serviceCode,
    region: regionCode,
    estimateFor: meta.estimateFor,
    version: meta.version,
    description: null,
    serviceCost: { monthly, upfront: 0 },
    serviceName: meta.serviceName,
    regionName,
  };

  return {
    // Generic, non-customer-identifying name (privacy: no db/cluster/env names).
    name: 'MAT recommended migration',
    services: { [serviceKey]: service },
    groups: {},
    groupSubtotal: { monthly, upfront: 0 },
    totalCost: { monthly, upfront: 0 },
    support: {},
    metaData: {
      locale: 'en_US',
      currency: 'USD',
      createdOn: nowIso,
      source: 'calculator-platform',
    },
  };
}
