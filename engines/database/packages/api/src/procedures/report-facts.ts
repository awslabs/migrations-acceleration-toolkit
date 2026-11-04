/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
/**
 * Deterministic aggregation of assessment/recommendation data into the exact
 * figures the migration-summary report needs.
 *
 * The report is written by the Kiro `report-agent`, but LLMs are unreliable at
 * summing dollar amounts and counts across many records. So every number and
 * table in the report is pre-computed here and injected into the prompt as
 * authoritative "computed figures"; the model only phrases the narrative around
 * them and never recomputes. Keep the section coverage here in lock-step with
 * the section outline in {@link ./review-assessment.ts}.
 */
import type { IInventoryData } from '../schema/discovery.js';
import type { IInventoryRecord } from '../schema/inventory.js';
import { usesRacFeature } from '../assessment-workflows/oracle/config.js';
import {
  isRdsLicenseModel,
  normalizeTargetPlatform,
  type RdsLicenseModel,
} from '../assessment-workflows/types.js';

type Rec = IInventoryRecord & Record<string, unknown>;

const round = (n: number): number => Math.round(n);
const tb = (gb: number): number => Math.round((gb / 1024) * 10) / 10;
const pct = (n: number, total: number): number =>
  total > 0 ? Math.round((n / total) * 1000) / 10 : 0;
const num = (v: unknown): number =>
  typeof v === 'number' && Number.isFinite(v) ? v : 0;
const truthy = (v: unknown): boolean => v === true;

const MAPPING_SAMPLE_LIMIT = 15;

/**
 * A database the user switched off on the review screen. It stays in the
 * inventory (and on screen, greyed out) but is out of scope for the migration,
 * so the report never speaks for it.
 */
function isExcluded(r: Rec): boolean {
  return r.included === false;
}

/** A record was successfully assessed and is in scope for cost/sizing rollups. */
function isAssessed(r: Rec): boolean {
  return r.assessmentStatus !== 'failure' && !!r.recInstanceType;
}

/** A record needs specialist / EC2 attention (surfaced regardless of scope). */
function isSpecialist(r: Rec): boolean {
  return (
    r.assessmentStatus === 'failure' ||
    (r.recTargetPlatform ?? '').toLowerCase() === 'ec2'
  );
}

function readinessCategory(r: Rec): string {
  const plat = (r.recTargetPlatform ?? '').toLowerCase();
  if (isSpecialist(r)) return 'Needs specialist / EC2';
  if (plat === 'rds-custom') return 'Ready for RDS Custom';
  if (plat.startsWith('rds')) return 'Ready for RDS';
  return 'Unassessed';
}

function sizeCategory(gb: number): string {
  if (gb < 50) return 'Small (< 50 GB)';
  if (gb < 500) return 'Medium (50-500 GB)';
  if (gb < 2048) return 'Large (500 GB - 2 TB)';
  return 'Very large (> 2 TB)';
}

const EFFORT: Record<string, string> = {
  'Ready for RDS': 'Low',
  'Ready for RDS Custom': 'Medium',
  'Needs specialist / EC2': 'High',
  Unassessed: 'Unknown',
};

function specialistReason(r: Rec): string {
  if (r.assessmentStatusReason) return String(r.assessmentStatusReason);
  const trail = r.assessmentEventTrail;
  if (Array.isArray(trail) && trail.length)
    return String(trail[trail.length - 1]);
  const feats = [
    ...(Array.isArray(r.eeFeatureUsage) ? r.eeFeatureUsage : []),
    ...(Array.isArray(r.featureUsage) ? r.featureUsage : []),
  ];
  if (feats.length) return feats.join('; ');
  return r.assessmentErrorCode
    ? String(r.assessmentErrorCode)
    : 'Requires specialist review';
}

/** Human-readable engine name for a record. */
function engineLabel(r: Rec): string {
  return (r.sourceEngine ?? '').toString().toLowerCase() === 'sqlserver'
    ? 'SQL Server'
    : 'Oracle';
}

/** Feature list (feature usage + Enterprise Edition feature usage) for a record. */
function featureList(r: Rec): string[] {
  return [
    ...(Array.isArray(r.featureUsage) ? r.featureUsage : []),
    ...(Array.isArray(r.eeFeatureUsage) ? r.eeFeatureUsage : []),
  ].map((f) => String(f));
}

/** Join up to `limit` database identifiers, appending "and N more" when clipped. */
function nameList(names: string[], limit = 8): string {
  if (names.length <= limit) return names.join(', ');
  return `${names.slice(0, limit).join(', ')} and ${names.length - limit} more`;
}

/**
 * Deterministically derive the "Notable Findings and Migration Concerns"
 * section. Every finding cites specific instances/versions/features from the
 * inventory, so it is computed in code (never left to the LLM). Findings are
 * only emitted when they apply, so an all-clean Oracle portfolio and a
 * SQL-Server-with-FILESTREAM portfolio each get a relevant set.
 */
function buildNotableFindings(
  all: Rec[],
  assessed: Rec[],
): { title: string; details: string[] }[] {
  const findings: { title: string; details: string[] }[] = [];

  // 1. Excluded instances (assessment failed → cannot migrate as-is).
  const failed = all.filter((r) => r.assessmentStatus === 'failure');
  if (failed.length) {
    findings.push({
      title: `Excluded instance${failed.length > 1 ? 's' : ''} — critical issue`,
      details: failed.map((r) => {
        const reason = r.assessmentStatusReason
          ? String(r.assessmentStatusReason)
          : specialistReason(r);
        const rec = r.recUpgradeNotes
          ? String(r.recUpgradeNotes)
          : 'Requires consultation with an AWS specialist for alternative migration paths.';
        return `**${r.dbIdentifier}** — migration assessment failed. Current version: ${engineLabel(r)} ${r.dbEngineVersion}. Reason: ${reason}. Recommendation: ${rec}`;
      }),
    });
  }

  // 2. Version upgrades required (grouped by current → target version).
  const upgrades = assessed.filter((r) => truthy(r.recIsUpgradeRequired));
  if (upgrades.length) {
    const paths = new Map<string, number>();
    for (const r of upgrades) {
      const key = `${engineLabel(r)} ${r.dbEngineVersion} → ${num(r.recTargetVersion)}`;
      paths.set(key, (paths.get(key) ?? 0) + 1);
    }
    findings.push({
      title: 'Version upgrades required',
      details: [
        `${upgrades.length} of ${assessed.length} assessed instance(s) require an engine version upgrade:`,
        ...[...paths.entries()].map(([path, n]) => `${n} instance(s): ${path}`),
        'This represents significant testing and validation effort for application compatibility.',
      ],
    });
  }

  // 3. Features requiring RDS Custom (e.g. FILESTREAM on SQL Server, or Oracle
  //    Enterprise features not supported on standard RDS).
  const custom = assessed.filter(
    (r) =>
      (r.recTargetPlatform ?? '').toString().toLowerCase() === 'rds-custom',
  );
  if (custom.length) {
    findings.push({
      title: 'Features requiring RDS Custom',
      details: [
        `${custom.length} instance(s) use features not supported on standard Amazon RDS and are recommended for RDS Custom:`,
        ...custom.map((r) => {
          const feats = featureList(r);
          return `**${r.dbIdentifier}**${feats.length ? ` (${feats.join(', ')})` : ''}`;
        }),
        'RDS Custom provides more control but adds operational overhead, uses a different pricing/management model, and typically needs native log shipping for migration (a longer cutover window).',
      ],
    });
  }

  // 4. Heterogeneous linked servers / database links to non-native databases.
  const linked = all.filter((r) =>
    featureList(r).some((f) => /linked server|heterogeneous/i.test(f)),
  );
  if (linked.length) {
    findings.push({
      title: 'Heterogeneous linked servers',
      details: [
        `${linked.length} instance(s) use heterogeneous linked servers: ${nameList(linked.map((r) => String(r.dbIdentifier)))}.`,
        'These connect to non-native databases and may require redesign or an alternative integration method on AWS.',
      ],
    });
  }

  // 5. Edition downgrades recommended (Enterprise → Standard), with any
  //    Developer-Edition (free, non-prod) exceptions.
  const isEnt = (e: unknown) => /enterprise/i.test(String(e ?? ''));
  const isStd = (e: unknown) => /standard/i.test(String(e ?? ''));
  const isDev = (e: unknown) => /developer/i.test(String(e ?? ''));
  const downgrades = assessed.filter(
    (r) => isEnt(r.dbEngineEdition) && isStd(r.recEdition),
  );
  const devExceptions = assessed.filter((r) => isDev(r.recEdition));
  if (downgrades.length || devExceptions.length) {
    const details: string[] = [];
    if (downgrades.length) {
      details.push(
        `${downgrades.length} instance(s) are recommended to downgrade from Enterprise to Standard Edition where Enterprise-specific features are not used, which can significantly reduce licensing costs.`,
      );
    }
    if (devExceptions.length) {
      details.push(
        `Exception: ${nameList(devExceptions.map((r) => String(r.dbIdentifier)))} recommended for Developer Edition (free licensing) for non-production use.`,
      );
    }
    findings.push({ title: 'Edition downgrades recommended', details });
  }

  // 6. Missing performance metrics (all-zero CPU/IOPS/throughput) → sizing is
  //    based on conservative estimates rather than observed workload.
  const zeroMetrics = assessed.filter(
    (r) =>
      num(r.clusterCpuAvgP99) === 0 &&
      num(r.clusterIopsAvgP99) === 0 &&
      num(r.clusterThroughputAvgP99) === 0,
  );
  if (zeroMetrics.length) {
    const scope =
      zeroMetrics.length === assessed.length
        ? 'All assessed instances'
        : `${zeroMetrics.length} assessed instance(s)`;
    findings.push({
      title: 'Missing performance metrics',
      details: [
        `${scope} report zero CPU, IOPS and throughput metrics.`,
        'Sizing recommendations therefore rely on conservative estimates rather than observed workload patterns, which may result in over- or under-provisioning.',
      ],
    });
  }

  // 7. High-availability configuration at source (e.g. Always On) → Multi-AZ.
  const isHa = (s: unknown) =>
    !!s && !/^(none|n\/a|na|standalone|-)?$/i.test(String(s).trim());
  const haInstances = all.filter((r) => isHa(r.haSetup));
  if (haInstances.length) {
    const setups = tally(haInstances, (r) => String(r.haSetup));
    const commonSetup = setups.sort((a, b) => b.count - a.count)[0]?.name;
    const multiAz = assessed.filter(
      (r) => truthy(r.recRequireMultiAZ) || truthy(r.requireMultiAZ),
    ).length;
    findings.push({
      title: 'High availability configuration',
      details: [
        `${haInstances.length} instance(s) currently use a high-availability configuration${commonSetup ? ` (e.g. ${commonSetup})` : ''}.`,
        `${multiAz} instance(s) are recommended for RDS Multi-AZ; the remaining instances were assessed as not requiring Multi-AZ, though production workloads should be reviewed.`,
      ],
    });
  }

  // 8. Storage allocation discrepancies (0 allocated but non-zero in use).
  const storageDiscrepancies = all.filter(
    (r) => num(r.storageAllocatedGb) === 0 && num(r.storageUsedGb) > 0,
  );
  if (storageDiscrepancies.length) {
    findings.push({
      title: 'Storage allocation discrepancies',
      details: [
        `${storageDiscrepancies.length} instance(s) report zero allocated storage but significant storage in use:`,
        ...storageDiscrepancies
          .slice(0, 10)
          .map(
            (r) =>
              `**${r.dbIdentifier}**: 0 GB allocated, ${round(num(r.storageUsedGb)).toLocaleString('en-US')} GB in use`,
          ),
        'This data inconsistency should be investigated and corrected before final migration planning.',
      ],
    });
  }

  return findings;
}

/** Ordered category totals from a list of {category} rows. */
function tally<T>(
  items: T[],
  key: (t: T) => string,
): { name: string; count: number }[] {
  const order: string[] = [];
  const counts = new Map<string, number>();
  for (const it of items) {
    const k = key(it);
    if (!counts.has(k)) order.push(k);
    counts.set(k, (counts.get(k) ?? 0) + 1);
  }
  return order.map((name) => ({ name, count: counts.get(name) ?? 0 }));
}

export interface ReportFacts {
  executiveSummary: {
    /** In-scope databases — excludes any the user switched off on review. */
    totalDatabases: number;
    assessedDatabases: number;
    /**
     * Databases the user explicitly excluded from the migration. They are
     * absent from every other figure in this report; the count is carried so
     * the report can say they were set aside rather than silently shrink.
     */
    excludedDatabases: number;
    byEngine: Record<string, number>;
    totalDataVolumeTB: number;
    onDemandAnnualCostUSD: number;
  };
  readiness: { category: string; count: number; percentage: number }[];
  specialistDatabases: { server: string; database: string; reason: string }[];
  /**
   * Deterministically-derived findings and migration concerns, each a titled
   * group of detail bullet strings. Only findings that apply to the portfolio
   * are included, so the set adapts to the data (and to the source engine).
   */
  notableFindings: { title: string; details: string[] }[];
  discovery: {
    byTypeVersion: { engine: string; version: string; count: number }[];
    totalCount: number;
    objectCounts: {
      databases: number;
      tables: number;
      views: number;
      indexes: number;
      storedProcedures: number;
    };
    bySize: {
      sizeCategory: string;
      count: number;
      totalSizeTB: number;
      percentage: number;
    }[];
    infrastructure: {
      sourceClusters: number;
      racClusters: number;
      singleInstance: number;
      totalSourceVcpu: number;
      totalSourceMemoryGB: number;
    };
  };
  compatibility: {
    overallReadiness: {
      migrationPath: string;
      count: number;
      percentage: number;
      effortLevel: string;
    }[];
    topCompatibilityIssues: string[];
  };
  targetArchitecture: {
    instanceDistribution: {
      instanceType: string;
      count: number;
      annualCostUSD: number;
    }[];
    instanceDistributionTotalUSD: number;
    engineEditionSummary: {
      engine: string;
      edition: string;
      instanceType: string;
      count: number;
      annualCostUSD: number;
    }[];
    storageSummary: {
      engine: string;
      storageType: string;
      sizeTB: number;
      annualCostUSD: number;
    }[];
    totalStorageTB: number;
    totalStorageCostUSD: number;
    highAvailability: {
      multiAzCount: number;
      readReplicas: {
        databaseCount: number;
        byInstanceType: { instanceType: string; count: number }[];
      };
    };
  };
  financial: {
    onDemandAnnualCostUSD: number;
    costBreakdown: {
      category: string;
      annualCostUSD: number;
      percentage: number;
    }[];
    commitments: {
      commitment: string;
      annualCostUSD: number;
      annualSavingsUSD: number;
    }[];
    rightSizing: {
      totalSourceVcpu: number;
      totalRecommendedVcpu: number;
      totalSourceMemoryGB: number;
      totalRecommendedMemoryGiB: number;
      overProvisionedDatabases: number;
    };
    licensing: {
      byolDatabases: number;
      /** SQL Server Bring Your Own Media — counted apart from BYOL. */
      byomDatabases: number;
      licenseIncludedDatabases: number;
    };
    /**
     * Yearly labor cost of operating the source estate vs. the recommended
     * AWS targets, from the DBC calculator. Only present when at least one
     * assessed record carries labor figures (AWS deployments with the DBC
     * integration configured); absent otherwise so the report section is
     * omitted rather than rendered with zeros.
     */
    laborCost?: {
      databases: number;
      sourceAnnualCostUSD: number;
      targetAnnualCostUSD: number;
      annualSavingsUSD: number;
    };
  };
  migration: {
    tooling: { tool: string; count: number; percentage: number }[];
    perDatabase: {
      database: string;
      sizeGB: number;
      tool: string;
      minimalDowntimeRequired: boolean;
      environment: unknown;
    }[];
    perDatabaseOmitted: number;
  };
}

/**
 * Compute every figure the report needs. The returned object is serialized as
 * JSON and injected into the prompt; field names are chosen to read clearly to
 * the model. All USD values are annual and rounded to whole dollars.
 */
export function buildReportFacts(data: IInventoryData): ReportFacts {
  const records = (data.records ?? []) as Rec[];
  // Everything below is scoped to the databases still included in the
  // migration. A database the user excluded on the review screen is out of the
  // migration entirely — it must not be counted in the portfolio totals, the
  // readiness mix, the discovery rollups or the findings, or the report would
  // describe work that is not going to happen. Only `excludedDatabases` records
  // that they were set aside.
  const excludedDatabases = records.filter(isExcluded).length;
  const all = records.filter((r) => !isExcluded(r));
  const assessed = all.filter(isAssessed);
  const specialists = all.filter(isSpecialist);

  const totalDatabases = all.length;

  // ── Engine mix ─────────────────────────────────────────────────────────
  const byEngine: Record<string, number> = {};
  for (const r of all) {
    const e = r.sourceEngine ?? 'unknown';
    byEngine[e] = (byEngine[e] ?? 0) + 1;
  }

  // ── Readiness (whole portfolio) ────────────────────────────────────────
  const readinessTally = tally(all, readinessCategory).filter(
    (t) => t.count > 0,
  );
  const readiness = readinessTally.map((t) => ({
    category: t.name,
    count: t.count,
    percentage: pct(t.count, totalDatabases),
  }));
  const overallReadiness = readiness.map((r) => ({
    migrationPath: r.category,
    count: r.count,
    percentage: r.percentage,
    effortLevel: EFFORT[r.category] ?? 'Unknown',
  }));

  // ── Specialist section ─────────────────────────────────────────────────
  const specialistRows = specialists.map((r) => ({
    server: r.clusterName,
    database: r.dbIdentifier,
    reason: specialistReason(r),
  }));

  const notableFindings = buildNotableFindings(all, assessed);

  // ── Discovery: type & version (whole portfolio) ────────────────────────
  const tvMap = new Map<
    string,
    { engine: string; version: string; count: number }
  >();
  for (const r of all) {
    const key = `${r.sourceEngine} ${r.dbEngineVersion}`;
    const cur = tvMap.get(key) ?? {
      engine: String(r.sourceEngine),
      version: String(r.dbEngineVersion),
      count: 0,
    };
    cur.count += 1;
    tvMap.set(key, cur);
  }
  const byTypeVersion = [...tvMap.values()];

  // ── Discovery: database object counts (whole portfolio) ────────────────
  // Databases = record count. Table/view/index/SP counts are summed from the
  // inventory when collected; when absent they aggregate to 0 and the report
  // renders "0 (not collected)".
  const objectCounts = {
    databases: totalDatabases,
    tables: all.reduce((s, r) => s + num(r.tableCount), 0),
    views: all.reduce((s, r) => s + num(r.viewCount), 0),
    indexes: all.reduce((s, r) => s + num(r.indexCount), 0),
    storedProcedures: all.reduce((s, r) => s + num(r.storedProcCount), 0),
  };

  // ── Discovery: size buckets (whole portfolio) ──────────────────────────
  const SIZE_ORDER = [
    'Small (< 50 GB)',
    'Medium (50-500 GB)',
    'Large (500 GB - 2 TB)',
    'Very large (> 2 TB)',
  ];
  const sizeMap = new Map<string, { count: number; gb: number }>();
  for (const r of all) {
    const gb = num(r.storageUsedGb);
    const cat = sizeCategory(gb);
    const cur = sizeMap.get(cat) ?? { count: 0, gb: 0 };
    cur.count += 1;
    cur.gb += gb;
    sizeMap.set(cat, cur);
  }
  const bySize = SIZE_ORDER.map((c) => ({ c, v: sizeMap.get(c) }))
    .filter((e): e is { c: string; v: { count: number; gb: number } } => !!e.v)
    .map(({ c, v }) => ({
      sizeCategory: c,
      count: v.count,
      totalSizeTB: tb(v.gb),
      percentage: pct(v.count, totalDatabases),
    }));
  const totalDataVolumeTB = tb(
    all.reduce((s, r) => s + num(r.storageUsedGb), 0),
  );

  // ── Discovery: infrastructure (whole portfolio) ────────────────────────
  // How many SOURCE databases run RAC, read from their collected feature usage
  // — this is portfolio discovery, so it describes what the customer has today,
  // not the `racRequired` answer about what the target needs.
  const racClusters = all.filter((r) => usesRacFeature(r.featureUsage)).length;
  const infrastructure = {
    sourceClusters: totalDatabases,
    racClusters,
    singleInstance: totalDatabases - racClusters,
    totalSourceVcpu: all.reduce((s, r) => s + num(r.clusterVcpuCount), 0),
    totalSourceMemoryGB: all.reduce(
      (s, r) => s + num(r.clusterTotalMemoryGb),
      0,
    ),
  };

  // ── Compatibility: observed blockers among specialist DBs ──────────────
  const blockerSet = new Set<string>();
  for (const r of specialists) {
    if (truthy(r.osLevelAccessRequired))
      blockerSet.add('OS-level access required');
    if (truthy(r.systemAccessRequired))
      blockerSet.add('SYS/SYSTEM-level access required');
    for (const f of Array.isArray(r.eeFeatureUsage) ? r.eeFeatureUsage : [])
      blockerSet.add(`Enterprise Edition feature: ${f}`);
  }
  const topCompatibilityIssues = [...blockerSet];

  // ── Target architecture: instance distribution ─────────────────────────
  const instMap = new Map<string, { count: number; usd: number }>();
  for (const r of assessed) {
    const it = String(r.recInstanceType);
    const cur = instMap.get(it) ?? { count: 0, usd: 0 };
    cur.count += 1;
    cur.usd += num(r.recPricingYearlyUSD);
    instMap.set(it, cur);
  }
  const instanceDistribution = [...instMap.entries()].map(
    ([instanceType, v]) => ({
      instanceType,
      count: v.count,
      annualCostUSD: round(v.usd),
    }),
  );

  const onDemandTotalUSD = round(
    assessed.reduce((s, r) => s + num(r.recPricingYearlyUSD), 0),
  );

  // ── Engine & edition summary ───────────────────────────────────────────
  const eeMap = new Map<
    string,
    {
      engine: string;
      edition: string;
      instanceType: string;
      count: number;
      usd: number;
    }
  >();
  for (const r of assessed) {
    const key = `${r.sourceEngine} ${r.recEdition} ${r.recInstanceType}`;
    const cur = eeMap.get(key) ?? {
      engine: String(r.sourceEngine),
      edition: String(r.recEdition),
      instanceType: String(r.recInstanceType),
      count: 0,
      usd: 0,
    };
    cur.count += 1;
    cur.usd += num(r.recPricingYearlyUSD);
    eeMap.set(key, cur);
  }
  const engineEditionSummary = [...eeMap.values()].map((v) => ({
    engine: v.engine,
    edition: v.edition,
    instanceType: v.instanceType,
    count: v.count,
    annualCostUSD: round(v.usd),
  }));

  // ── Storage summary ────────────────────────────────────────────────────
  const stMap = new Map<
    string,
    { engine: string; storageType: string; gb: number; usd: number }
  >();
  for (const r of assessed) {
    const key = `${r.sourceEngine} ${r.recStorageType}`;
    const cur = stMap.get(key) ?? {
      engine: String(r.sourceEngine),
      storageType: String(r.recStorageType),
      gb: 0,
      usd: 0,
    };
    cur.gb += num(r.recStorageSizeGB);
    cur.usd += num(r.recStorageYearlyUSD);
    stMap.set(key, cur);
  }
  const storageSummary = [...stMap.values()].map((v) => ({
    engine: v.engine,
    storageType: v.storageType,
    sizeTB: tb(v.gb),
    annualCostUSD: round(v.usd),
  }));
  const totalStorageTB = tb(
    assessed.reduce((s, r) => s + num(r.recStorageSizeGB), 0),
  );
  const totalStorageCostUSD = round(
    assessed.reduce((s, r) => s + num(r.recStorageYearlyUSD), 0),
  );

  // ── HA & read replicas ─────────────────────────────────────────────────
  const multiAzCount = assessed.filter(
    (r) => truthy(r.recRequireMultiAZ) || truthy(r.requireMultiAZ),
  ).length;
  const replicaDbs = assessed.filter((r) => num(r.recReadReplicaCount) >= 1);
  const replicaTypeMap = new Map<string, number>();
  for (const r of replicaDbs) {
    const t = String(r.recReadReplicaInstanceType);
    replicaTypeMap.set(t, (replicaTypeMap.get(t) ?? 0) + 1);
  }
  const readReplicas = {
    databaseCount: replicaDbs.length,
    byInstanceType: [...replicaTypeMap.entries()].map(
      ([instanceType, count]) => ({
        instanceType,
        count,
      }),
    ),
  };

  // ── Financial: cost breakdown ──────────────────────────────────────────
  const readReplicaUSD = round(
    assessed.reduce((s, r) => s + num(r.recReadReplicaYearlyUSD), 0),
  );
  const storageUSD = totalStorageCostUSD;
  const computeUSD = onDemandTotalUSD - storageUSD - readReplicaUSD;
  const costBreakdown = [
    {
      category: 'Compute',
      annualCostUSD: computeUSD,
      percentage: pct(computeUSD, onDemandTotalUSD),
    },
    {
      category: 'Storage',
      annualCostUSD: storageUSD,
      percentage: pct(storageUSD, onDemandTotalUSD),
    },
    {
      category: 'Read replicas',
      annualCostUSD: readReplicaUSD,
      percentage: pct(readReplicaUSD, onDemandTotalUSD),
    },
  ].filter((row) => row.annualCostUSD > 0);

  // ── Financial: commitments (skip options missing for any assessed rec) ──
  const COMMITMENTS: { label: string; field: keyof IInventoryRecord }[] = [
    {
      label: 'RI 1yr Full Upfront',
      field: 'recPricingRi1yrFullUpfrontYearlyUSD',
    },
    {
      label: 'RI 3yr Full Upfront',
      field: 'recPricingRi3yrFullUpfrontYearlyUSD',
    },
    {
      label: 'RI 3yr Partial Upfront',
      field: 'recPricingRi3yrPartialUpfrontYearlyUSD',
    },
    { label: 'Savings Plan 1yr', field: 'recPricingSavingsPlan1yrYearlyUSD' },
  ];
  const commitments: {
    commitment: string;
    annualCostUSD: number;
    annualSavingsUSD: number;
  }[] = [
    {
      commitment: 'On-Demand',
      annualCostUSD: onDemandTotalUSD,
      annualSavingsUSD: 0,
    },
  ];
  for (const c of COMMITMENTS) {
    // Include the option if any assessed record is priced for it. Records
    // without a price for this option — e.g. bundled license-included SQL
    // Server has no Savings Plan rate, or an instance class has no RI offer —
    // fall back to their on-demand price, so the blended total still covers the
    // whole fleet and stays comparable to the On-Demand total (savings accrue
    // only from the records actually priced for the option). Skipping the
    // option whenever a single record lacked a price previously dropped every
    // option for mixed fleets (some DBs RI-only, some SP-only), which removed
    // the whole Reserved Instance & Savings Plan section and its chart.
    if (!assessed.some((r) => typeof r[c.field] === 'number')) continue;
    const totalUSD = round(
      assessed.reduce(
        (s: number, r) =>
          s +
          (typeof r[c.field] === 'number'
            ? num(r[c.field])
            : num(r.recPricingYearlyUSD)),
        0,
      ),
    );
    commitments.push({
      commitment: c.label,
      annualCostUSD: totalUSD,
      annualSavingsUSD: onDemandTotalUSD - totalUSD,
    });
  }

  // ── Financial: labor cost (DBC calculator, AWS deployments only) ────────
  const laborRecords = assessed.filter(
    (r) =>
      typeof r.recSourceLaborYearlyUSD === 'number' ||
      typeof r.recTargetLaborYearlyUSD === 'number',
  );
  const laborCost =
    laborRecords.length > 0
      ? (() => {
          const sourceAnnualCostUSD = round(
            laborRecords.reduce(
              (s, r) => s + num(r.recSourceLaborYearlyUSD),
              0,
            ),
          );
          const targetAnnualCostUSD = round(
            laborRecords.reduce(
              (s, r) => s + num(r.recTargetLaborYearlyUSD),
              0,
            ),
          );
          return {
            databases: laborRecords.length,
            sourceAnnualCostUSD,
            targetAnnualCostUSD,
            annualSavingsUSD: sourceAnnualCostUSD - targetAnnualCostUSD,
          };
        })()
      : undefined;

  // ── Financial: right-sizing rollup ─────────────────────────────────────
  const rightSizing = {
    totalSourceVcpu: assessed.reduce((s, r) => s + num(r.clusterVcpuCount), 0),
    totalRecommendedVcpu: assessed.reduce(
      (s, r) => s + num(r.recInstanceVcpu),
      0,
    ),
    totalSourceMemoryGB: assessed.reduce(
      (s, r) => s + num(r.clusterTotalMemoryGb),
      0,
    ),
    totalRecommendedMemoryGiB: assessed.reduce(
      (s, r) => s + num(r.recInstanceMemoryGib),
      0,
    ),
    overProvisionedDatabases: assessed.filter(
      (r) => num(r.recInstanceVcpu) < num(r.clusterVcpuCount),
    ).length,
  };

  // ── Financial: licensing rollup ────────────────────────────────────────
  // Read from `recLicenseModel`, with the legacy combined `recTargetPlatform`
  // normalized as the fallback for records assessed before the platform/license
  // split. Counting `recTargetPlatform === 'rds-byol'` stopped working at that
  // split: the value no longer exists, so every BYOL *and* BYOM record was
  // reported as License Included.
  //
  // BYOM is counted separately rather than folded into bring-your-own: it is a
  // distinct commercial position (customer-supplied SQL Server media under
  // Software Assurance) and the whole point of distinguishing it is that its
  // cost differs from both of the others.
  const licenseModelOf = (r: Rec): RdsLicenseModel | undefined => {
    if (isRdsLicenseModel(r.recLicenseModel)) return r.recLicenseModel;
    return normalizeTargetPlatform(String(r.recTargetPlatform ?? ''))
      ?.licenseModel;
  };
  const countBy = (model: RdsLicenseModel) =>
    assessed.filter((r) => licenseModelOf(r) === model).length;
  const byomDatabases = countBy('byom');
  const byolDatabases = countBy('byol');
  const licensing = {
    byolDatabases,
    byomDatabases,
    licenseIncludedDatabases: assessed.length - byolDatabases - byomDatabases,
  };

  // ── Migration: tooling ─────────────────────────────────────────────────
  const toolTally = tally(assessed, (r) => String(r.recMigrationStrategy));
  const tooling = toolTally.map((t) => ({
    tool: t.name,
    count: t.count,
    percentage: pct(t.count, assessed.length),
  }));

  // ── Migration: per-database sample ─────────────────────────────────────
  const perDatabase = assessed.slice(0, MAPPING_SAMPLE_LIMIT).map((r) => ({
    database: r.dbIdentifier,
    sizeGB: num(r.storageUsedGb),
    tool: String(r.recMigrationStrategy ?? ''),
    minimalDowntimeRequired: truthy(r.minimalCutoverDowntimeRequired),
    environment: r.environment,
  }));
  const perDatabaseOmitted = Math.max(
    0,
    assessed.length - MAPPING_SAMPLE_LIMIT,
  );

  return {
    executiveSummary: {
      totalDatabases,
      assessedDatabases: assessed.length,
      excludedDatabases,
      byEngine,
      totalDataVolumeTB,
      onDemandAnnualCostUSD: onDemandTotalUSD,
    },
    readiness,
    specialistDatabases: specialistRows,
    notableFindings,
    discovery: {
      byTypeVersion,
      totalCount: totalDatabases,
      objectCounts,
      bySize,
      infrastructure,
    },
    compatibility: { overallReadiness, topCompatibilityIssues },
    targetArchitecture: {
      instanceDistribution,
      instanceDistributionTotalUSD: onDemandTotalUSD,
      engineEditionSummary,
      storageSummary,
      totalStorageTB,
      totalStorageCostUSD,
      highAvailability: { multiAzCount, readReplicas },
    },
    financial: {
      onDemandAnnualCostUSD: onDemandTotalUSD,
      costBreakdown,
      commitments,
      rightSizing,
      licensing,
      ...(laborCost && { laborCost }),
    },
    migration: { tooling, perDatabase, perDatabaseOmitted },
  };
}
