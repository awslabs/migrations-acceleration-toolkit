/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import {
  DeploymentEnvironment,
  DeploymentEnvironmentSchema,
  MaxCapacity,
  RdsLicenseModel,
  RdsPlatform,
  SqlServerEdition,
  SqlServerUtilisationMetrics,
  TargetAssessmentResult,
} from '../types';
import { SqlServerAssessmentError, TARGET_SELECTION_ERRORS } from './error';
import {
  calculateIOPSRequirements,
  calculateMemoryRequirements,
  calculateStorageSize,
  calculateThrougputRequirements,
  calculatevCPURequirements,
} from './sizing-rds';

import { getSqlServerByomInstanceClasses } from '../pricing-client';
import { sqlServerConfig } from './config';

interface TargetAssessmentInput {
  needsOsLevelOrSysAccess: boolean;
  version: number;
  featureUsage: string[];
  utilisationMetrics: SqlServerUtilisationMetrics;
  softwareAssuranceAvailable: boolean;
  biFeaturesInUse: string[];
  /**
   * Whether the workload requires SQL Server Analysis Services.
   *
   * Taken as a raw answer rather than pre-mapped into `biFeaturesInUse`
   * because one of the incompatibilities it implies — SSAS on SQL Server 2022 —
   * depends on the *recommended* version, which only this step knows. The
   * combinations that depend on inventory answers alone (SSAS on Multi-AZ,
   * SSRS with a read replica) are mapped by `buildSqlServerBiFeatures`.
   */
  requiresSSAS?: boolean;
}

/**
 * Inputs to the BYOM eligibility decision for a record already routed to
 * regular Amazon RDS.
 *
 * Deliberately separate from `TargetAssessmentInput`: the gates key off the
 * *recommended* edition and major version, which are only known after the
 * version-upgrade and edition-downgrade steps have run — i.e. after the
 * platform decision.
 */
interface ByomEligibilityInput {
  /** Recommended (post-downgrade / non-prod Developer) edition. */
  recommendedEdition: SqlServerEdition;
  /** Recommended (post-upgrade) SQL Server major version. */
  recommendedMajorVersion: number;
  /** Target AWS region for the migration. */
  region: string;
  /** Whether the workload requires SQL Server Reporting Services. */
  requiresSSRS: boolean;
  /** Whether the workload requires SQL Server Analysis Services. */
  requiresSSAS: boolean;
  /** Whether the customer has active Microsoft Software Assurance. */
  softwareAssuranceAvailable: boolean;
  /** Deployment environment; Developer Edition is only viable off production. */
  environment?: DeploymentEnvironment;
}

function decideTarget(
  input: TargetAssessmentInput,
  eventTrail: string[],
): TargetAssessmentResult {
  eventTrail.push('Starting target assessment...');

  // step 1: os level access assessment
  eventTrail.push('Checking if OS or system level access is required...');
  if (input.needsOsLevelOrSysAccess) {
    eventTrail.push(
      'OS or system level access required, proceeding with version and upgrade path asessment...',
    );

    // step 2: version and upgrade path assessment
    const versionUpgradeAssessment = assessVersionAndUpgradePath(
      input,
      eventTrail,
    );

    if (versionUpgradeAssessment) {
      return versionUpgradeAssessment;
    } else {
      return capacityAssessmentForRdsCustom(input, eventTrail);
    }
  }

  // step 3: feature compatibility check
  const isUsingUnsupportedFeature = checkFeatureCompatibility(
    input,
    eventTrail,
  );

  if (isUsingUnsupportedFeature) {
    eventTrail.push(
      'Unsupported features detected, suggesting RDS custom, proceeding with RDS custom capacity check...',
    );
    return capacityAssessmentForRdsCustom(input, eventTrail);
  }

  // step 4: capacity assessment
  eventTrail.push(
    'All features are supported, suggesting RDS, proceeding with RDS capacity check...',
  );
  return capacityAssessmentForRds(input, eventTrail);
}

function assessVersionAndUpgradePath(
  input: TargetAssessmentInput,
  eventTrail: string[],
): TargetAssessmentResult | undefined {
  eventTrail.push('Assessing version and upgrade path...');
  if (input.version >= 15) {
    eventTrail.push(
      `Source version is ${input.version} which is newer or equal to SQL Server 2019 (15), checking RDS custom capacity...  `,
    );
    return undefined;
  }

  eventTrail.push(
    `Source version is ${input.version} which is older than SQL Server 2019 (15) detected, suggesting EC2...`,
  );
  return { target: 'ec2', licenseModel: 'byol' };
}

function checkFeatureCompatibility(
  input: TargetAssessmentInput,
  eventTrail: string[],
): boolean {
  eventTrail.push(
    'Checking if any unsupported features are unsed by the application...',
  );
  if (
    sqlServerConfig.rdsUnsupportedFeatures.some((x) =>
      input.featureUsage.includes(x),
    )
  ) {
    eventTrail.push(
      `Unsupported features detected, ${sqlServerConfig.rdsUnsupportedFeatures
        .filter((x) => input.featureUsage.includes(x))
        .join(', ')}`,
    );
    return true;
  }

  return false;
}

function capacityAssessmentForRds(
  input: TargetAssessmentInput,
  eventTrail: string[],
): TargetAssessmentResult {
  eventTrail.push('Assessing capacity for RDS...');
  if (isWithinRdsCapacity(input, sqlServerConfig.rdsMaxCapacity)) {
    eventTrail.push(
      'Capacity is within RDS limits, proceeding BI unsupported features check...',
    );
    const biFeatures = [
      ...input.biFeaturesInUse,
      // Version-dependent, so derivable only here: RDS does not offer SSAS on
      // SQL Server 2022.
      ...(input.requiresSSAS && input.version === 16
        ? ['SSAS on SQL 2022']
        : []),
    ];
    const unsupportedInUse = sqlServerConfig.unsupportedBIFeatures.filter((x) =>
      biFeatures.includes(x),
    );
    if (unsupportedInUse.length > 0) {
      eventTrail.push(
        `BI unsupported features detected, ${unsupportedInUse.join(
          ', ',
        )} suggesting discussion with AWS DB Specialist SA...`,
      );
      // Name the combination in the message, not just on the trail: this is the
      // record's `assessmentStatusReason`, and "unsupported BI features" alone
      // leaves the reviewer no idea which answer caused it.
      throw new SqlServerAssessmentError(
        TARGET_SELECTION_ERRORS.UNSUPPORTED_BI_FEATURES,
        `Amazon RDS does not support this BI requirement (${unsupportedInUse.join(
          ', ',
        )}); contact an AWS DB Specialist SA`,
        'target-selection',
      );
    } else {
      // Platform decided. The license model (License Included vs BYOM) is
      // resolved later by `assessByomEligibility`, once the recommended edition
      // and major version are known; 'li' is the provisional default so a
      // record is never left without a license model.
      eventTrail.push('All checks passed, proceeding with RDS...');
      return { target: 'rds', licenseModel: 'li' };
    }
  } else {
    eventTrail.push(
      'Capacity exceeds RDS limits, suggesting discussion with AWS DB Specialist SA...',
    );
    throw new SqlServerAssessmentError(
      TARGET_SELECTION_ERRORS.CAPACITY_EXCEEDS_RDS,
      'Capacity exceeds RDS limits, contact AWS DB Specialist SA',
      'target-selection',
    );
  }
}

function capacityAssessmentForRdsCustom(
  input: TargetAssessmentInput,
  eventTrail: string[],
): TargetAssessmentResult {
  eventTrail.push('Assessing capacity for RDS Custom...');
  if (isWithinRdsCapacity(input, sqlServerConfig.rdsCustomMaxCapacity)) {
    eventTrail.push(
      'Capacity is within RDS Custom limits, proceeding with RDS Custom...',
    );
    if (input.softwareAssuranceAvailable) {
      eventTrail.push(
        'Software Assurance available, proceeding with RDS Custom for SQL Server BYOM...',
      );
      return { target: 'rds-custom', licenseModel: 'byom' };
    } else {
      eventTrail.push(
        'Software Assurance not available, proceeding with RDS Custom for SQL Server License Included...',
      );
      return { target: 'rds-custom', licenseModel: 'li' };
    }
  } else {
    eventTrail.push(
      'Capacity exceeds RDS Custom limits, suggesting discussion with AWS DB Specialist SA...',
    );
    throw new SqlServerAssessmentError(
      TARGET_SELECTION_ERRORS.CAPACITY_EXCEEDS_RDS_CUSTOM,
      'Capacity exceeds RDS Custom limits, contact AWS DB Specialist SA',
      'target-selection',
    );
  }
}

function isWithinRdsCapacity(
  input: TargetAssessmentInput,
  maxCapacity: MaxCapacity,
): boolean {
  const vCPURequirement = calculatevCPURequirements(input.utilisationMetrics);
  const memoryRequirement = calculateMemoryRequirements(
    input.utilisationMetrics,
  );
  const iopsRequirement = calculateIOPSRequirements(input.utilisationMetrics);
  const storageRequirement = calculateStorageSize(input.utilisationMetrics);
  const throughputRequirement = calculateThrougputRequirements(
    input.utilisationMetrics,
  );

  return (
    vCPURequirement <= maxCapacity.vCPU &&
    memoryRequirement <= maxCapacity.memory &&
    iopsRequirement <= maxCapacity.iops &&
    storageRequirement <= maxCapacity.storage &&
    throughputRequirement <= maxCapacity.throughput
  );
}

/**
 * The pricing-dataset `databaseEdition` a recommended edition is costed under.
 * BYOM is only published for Standard and Enterprise; Web has no BYOM offering.
 */
function byomPricingEdition(
  edition: SqlServerEdition,
): 'Enterprise' | 'Standard' | undefined {
  if (edition === 'enterprise-edition') return 'Enterprise';
  if (edition === 'standard-edition') return 'Standard';
  return undefined;
}

/**
 * Decide the license model for a record already routed to **regular Amazon RDS**
 * (BYOM on RDS Custom is decided in `capacityAssessmentForRdsCustom`, which has
 * no edition/version/region constraints).
 *
 * Gates, in order, each falling back to License Included:
 *  1. edition — Enterprise or Standard, or Developer outside production;
 *  2. recommended major version — 2019 / 2022 / 2025;
 *  3. no SSRS / SSAS requirement (neither runs under BYOM);
 *  4. the target region publishes BYOM prices for the recommended edition;
 *  5. active Software Assurance (License Mobility is what makes BYOM legal).
 *
 * Gate 4 reads published pricing rather than
 * `DescribeOrderableDBInstanceOptions`: `bring-your-own-media` is a valid
 * license model there, but it returns no orderable options until the account
 * completes the BYOM own-media prerequisite, whereas the pricing dataset
 * enumerates exactly where AWS offers BYOM.
 *
 * Developer Edition skips the Software Assurance gate: AWS already publishes the
 * Developer engines as "Bring your own media" and the Developer licence is free,
 * so there is no Software Assurance precondition to check.
 */
async function assessByomEligibility(
  input: ByomEligibilityInput,
  eventTrail: string[],
): Promise<RdsLicenseModel> {
  eventTrail.push(
    'Assessing BYOM (Bring Your Own Media) eligibility for the RDS recommendation...',
  );

  const isDeveloper = input.recommendedEdition === 'developer-edition';
  const isProd = input.environment === DeploymentEnvironmentSchema.enum.prod;

  // Gate 1: edition.
  if (isDeveloper && isProd) {
    eventTrail.push(
      'Recommended edition is Developer Edition in a production environment, which is not licensed for production use; falling back to RDS License Included...',
    );
    return 'li';
  }
  const pricingEdition = isDeveloper
    ? undefined
    : byomPricingEdition(input.recommendedEdition);
  if (!isDeveloper && !pricingEdition) {
    eventTrail.push(
      `Recommended edition ${input.recommendedEdition} has no BYOM offering (BYOM covers Enterprise, Standard and Developer only); falling back to RDS License Included...`,
    );
    return 'li';
  }

  // Gate 2: recommended major version.
  const byomVersions: readonly number[] =
    sqlServerConfig.byomSupportedMajorVersions;
  if (!byomVersions.includes(input.recommendedMajorVersion)) {
    eventTrail.push(
      `Recommended SQL Server major version ${input.recommendedMajorVersion} is not offered with BYOM (supported: ${sqlServerConfig.byomSupportedMajorVersions.join(', ')}); falling back to RDS License Included...`,
    );
    return 'li';
  }

  // Gate 3: SSRS / SSAS.
  if (input.requiresSSRS || input.requiresSSAS) {
    const required = [
      input.requiresSSRS ? 'SSRS' : undefined,
      input.requiresSSAS ? 'SSAS' : undefined,
    ]
      .filter(Boolean)
      .join(' and ');
    eventTrail.push(
      `Workload requires ${required}, which RDS does not offer under BYOM; falling back to RDS License Included...`,
    );
    return 'li';
  }

  // Gate 4: region. Developer is published under its own editions, which the
  // Developer sizing/pricing path resolves; only Enterprise/Standard need the
  // BYOM region probe.
  if (pricingEdition) {
    // A pricing-dataset failure must not fail the assessment: BYOM is an
    // optimisation on top of a recommendation that is already valid under
    // License Included, so an unanswerable probe degrades to License Included
    // with the reason on the trail (the same way the cost features degrade).
    let byomClasses: Set<string>;
    try {
      byomClasses = await getSqlServerByomInstanceClasses(
        input.region,
        pricingEdition,
      );
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      eventTrail.push(
        `Unable to determine BYOM availability in ${input.region} (${message}); falling back to RDS License Included...`,
      );
      return 'li';
    }
    if (byomClasses.size === 0) {
      eventTrail.push(
        `AWS publishes no SQL Server ${pricingEdition} BYOM pricing in ${input.region}, so BYOM is not offered there; falling back to RDS License Included...`,
      );
      return 'li';
    }
    const families = Array.from(
      new Set(
        Array.from(byomClasses)
          .map((cls) => cls.split('.')[1])
          .filter(Boolean),
      ),
    ).sort();
    eventTrail.push(
      `BYOM is offered for SQL Server ${pricingEdition} in ${input.region} on instance families: ${families.join(', ')}`,
    );
  }

  // Gate 5: Software Assurance.
  if (isDeveloper) {
    eventTrail.push(
      'Recommended edition is Developer Edition, which AWS offers as Bring Your Own Media with no Software Assurance precondition; proceeding with RDS BYOM...',
    );
    return 'byom';
  }
  if (!input.softwareAssuranceAvailable) {
    eventTrail.push(
      'Microsoft Software Assurance is not available, so License Mobility cannot be used; falling back to RDS License Included...',
    );
    return 'li';
  }

  eventTrail.push(
    'All BYOM checks passed (edition, version, no SSRS/SSAS, region and active Software Assurance); proceeding with RDS BYOM...',
  );
  return 'byom';
}

/**
 * Clamp a license model to one SQL Server on AWS actually offers.
 *
 * SQL Server has **no BYOL**: its bring-your-own model is BYOM ("Bring your own
 * media", via License Mobility through Software Assurance). `RdsLicenseModel` is
 * engine-agnostic, so `byol` can arrive from an explicit `recLicenseModel`
 * override and would otherwise be reported as the recommendation while
 * `pricingLicenseModel` — which maps any non-License-Included type on a
 * `sqlserver*` engine to "Bring your own media" — had priced it as BYOM. The
 * mismatch then reaches the DBC request, the calculator estimate and IaC
 * generation as a SQL Server + BYOL pair that does not exist.
 *
 * Coerced to BYOM rather than rejected: `byol` expresses the same customer
 * intent ("I bring the licence") and is exactly what the pricing layer already
 * charged for, so this makes the reported model agree with the cost rather than
 * failing a record over vocabulary.
 *
 * The Oracle counterpart is `resolveOracleLicenseModel`.
 */
/**
 * Reconcile the recommended edition with the license model, returning the
 * edition to recommend.
 *
 * **Developer Edition + License Included is not a pair AWS offers.** RDS
 * publishes Developer only as "Bring your own media" (its SQL Server licence is
 * free, so there is no License Included Developer SKU to sell), which is why
 * `byomPricingEdition` reports no BYOM pricing edition for it and the Developer
 * sizing path reads its own `sqlserver-dev-*` SKUs.
 *
 * Every BYOM gate falls back to License Included, which is right for Enterprise
 * and Standard but left a Developer recommendation paired with a license model
 * that does not exist for it — and that pair then drove sizing, pricing and IaC
 * generation. The same pair is reachable from a `recLicenseModel: 'li'`
 * override on a non-prod Developer record, which is why this runs after *both*
 * paths rather than inside the gates.
 *
 * The fallback is the source edition, because Developer was only ever chosen as
 * a non-prod optimisation over it (`recommendDeveloperForNonProd`), so dropping
 * the optimisation lands exactly where the recommendation would have been
 * without it. A Developer *source* has no paid edition to return to and is only
 * reachable through an edition override, so it falls back to Standard — the
 * cheapest edition AWS does offer with License Included.
 *
 * EC2 is exempt: the database is self-managed there, the license is
 * customer-provided whatever the record says, and Developer is an ordinary
 * target.
 */
function reconcileSqlServerEditionLicense(
  recommendedEdition: SqlServerEdition,
  sourceEdition: SqlServerEdition,
  licenseModel: RdsLicenseModel,
  target: RdsPlatform,
  eventTrail: string[],
): SqlServerEdition {
  if (
    target === 'ec2' ||
    recommendedEdition !== 'developer-edition' ||
    licenseModel !== 'li'
  ) {
    return recommendedEdition;
  }
  const fallback: SqlServerEdition =
    sourceEdition === 'developer-edition' ? 'standard-edition' : sourceEdition;
  eventTrail.push(
    `Developer Edition is only offered with Bring Your Own Media, so it cannot be recommended with License Included; recommending ${fallback} instead...`,
  );
  return fallback;
}

function resolveSqlServerLicenseModel(
  requested: RdsLicenseModel,
  eventTrail: string[],
): RdsLicenseModel {
  if (requested === 'byol') {
    eventTrail.push(
      'Requested license model is BYOL, which SQL Server does not offer on AWS; using BYOM (Bring Your Own Media) instead...',
    );
    return 'byom';
  }
  return requested;
}

export {
  assessByomEligibility,
  decideTarget,
  reconcileSqlServerEditionLicense,
  resolveSqlServerLicenseModel,
};
export type { ByomEligibilityInput };
