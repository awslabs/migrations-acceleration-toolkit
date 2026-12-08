/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import {
  AssessmentResult,
  Edition,
  OracleAssessmentInput,
  OracleAssessmentQuestionnaires,
  OracleAssessmentResult,
  OracleMigrationDecisionOutput,
  RdsLicenseModel,
  RdsPlatform,
  RecommendationOverrides,
  TargetAssessmentResult,
  pricingLicenseTypeFor,
} from '../types';
import {
  EDITION_DOWNGRADE_ERRORS,
  OracleAssessmentError,
  SIZING_ERRORS,
  TARGET_SELECTION_ERRORS,
} from './errors';

import { assessVersionUpgrade } from './version-upgrade';
import {
  decideOracleTarget,
  reconcileOracleEditionLicense,
  resolveOracleLicenseModel,
} from './target-selection';
import {
  downgradeEdition,
  exceedsStandardEditionLimits,
  STANDARD_EDITION_MAX_MEMORY_GIB,
  STANDARD_EDITION_MAX_VCPU,
} from './downgrade-decision';
import { migrationDecision } from './migration-decision';
import { calculatevCPURequirements, sizeRdsInstance } from './sizing-rds';
import {
  resolveReadReplicaCount,
  resolveReadReplicaSizing,
} from '../rds-client';
import { ReadReplicaSizing } from '../types';
import { projectRouteBCost } from './route-b-cost';

/**
 * Extracts the major version number from an Oracle version string.
 * Handles formats like "19.0.0.0.0", "19", "21.0.0.0.0", etc.
 * RDS DescribeDBEngineVersions uses MajorEngineVersion (e.g., "19") to match
 * full engine versions like "19.0.0.0.ru-2021-01.rur-2021-01.r2".
 */
export function parseOracleMajorVersion(version: string): number {
  const major = parseInt(version.split('.')[0], 10);
  if (isNaN(major) || major <= 0) {
    throw new OracleAssessmentError(
      'INVALID_VERSION',
      `Unable to parse Oracle major version from "${version}"`,
      'version-upgrade',
    );
  }
  return major;
}

export async function getOracleAssessment(
  input: OracleAssessmentInput,
  questionaires: OracleAssessmentQuestionnaires,
  overrides?: RecommendationOverrides,
): Promise<OracleAssessmentResult> {
  const eventTrail: string[] = [];
  eventTrail.push(`Starting Oracle assessment...`);

  // Track the phase in flight so an unexpected exception (e.g. a transient AWS
  // SDK failure inside sizing) can be reported against the right phase with the
  // trail accumulated so far, instead of collapsing into an empty-trail
  // UNKNOWN_ERROR.
  let currentPhase: NonNullable<AssessmentResult['error']>['phase'] =
    'version-upgrade';

  try {
    // Parse major version from input string (e.g., "19.0.0.0.0" -> 19, "19" -> 19)
    const majorVersion = parseOracleMajorVersion(input.databaseVersion);
    eventTrail.push(
      `Parsed major version ${majorVersion} from input version "${input.databaseVersion}"`,
    );

    // phase 1: version upgrade assessment.
    // A manual override of the target version short-circuits the upgrade
    // decision (and its incompatibility errors) — the user has chosen a target.
    let versionUpgradeAssessment;
    if (overrides?.targetVersion !== undefined) {
      eventTrail.push(
        `Using overridden target version: ${overrides.targetVersion}`,
      );
      versionUpgradeAssessment = {
        target: overrides.targetVersion,
        isUpgradeRequired: overrides.targetVersion > majorVersion,
      };
    } else {
      versionUpgradeAssessment = assessVersionUpgrade(
        {
          currentVersion: majorVersion,
          isCOTSApplication: questionaires.isIsvCotsApplication,
          isCompatibleWithMinimumSupportedVersion:
            questionaires.isCompatibleWithMinimumVersion,
          isCOTSApplicationCompatibleWithMinimumSupportedVersion:
            questionaires.isCOTSApplicationCompatibleWithMinimumSupportedVersion,
        },
        eventTrail,
      );
    }

    // phase 2: target assessment.
    // A manual override of the target platform is taken as-is (including 'ec2',
    // which the user may explicitly choose), bypassing the normal decision.
    currentPhase = 'target-selection';

    // A license-model override has to be visible to `decideOracleTarget`, not
    // just applied to its result: the platform decision itself branches on the
    // License Included preference and *throws* when License Included is asked
    // for above 16 vCPU. A reviewer overriding the license model to BYOL to get
    // past that error would otherwise still hit it.
    const preferLicenseIncluded =
      overrides?.licenseModel !== undefined
        ? overrides.licenseModel === 'li'
        : questionaires.preferLicenseIncluded;

    let platform: RdsPlatform;
    let computedLicenseModel: RdsLicenseModel | undefined;
    if (overrides?.targetPlatform !== undefined) {
      eventTrail.push(
        `Using overridden target platform: ${overrides.targetPlatform}`,
      );
      platform = overrides.targetPlatform;
    } else {
      const decided = decideOracleTarget(
        {
          version: versionUpgradeAssessment.target.toString(),
          featureUsage: input.featureUsage,
          needsOsLevelOrSysAccess:
            questionaires.osLevelAccessRequired ||
            questionaires.systemAccessRequired,
          preferLicenseIncluded,
          racRequired: questionaires.racRequired,
          utilisationMetrics: input.utilisationMetrics,
        },
        eventTrail,
      );
      platform = decided.target;
      computedLicenseModel = decided.licenseModel;
    }

    if (overrides?.licenseModel !== undefined) {
      eventTrail.push(
        `Using overridden license model: ${overrides.licenseModel}`,
      );
    }

    // One clamp for every path. `decideOracleTarget` enforces the vCPU ceiling
    // on License Included but not the edition rule, and the override path
    // enforces neither, so both results are narrowed to a license model Oracle
    // actually offers before anything downstream — sizing, read-replica
    // pricing, the DBC request, the calculator estimate — reads it.
    const targetAssessment: TargetAssessmentResult = {
      target: platform,
      licenseModel: resolveOracleLicenseModel(
        {
          platform,
          requested: overrides?.licenseModel ?? computedLicenseModel,
          preferLicenseIncluded,
          // Only needed where `decideOracleTarget` was bypassed: it enforces the
          // License Included vCPU ceiling itself (as a specialist error), so
          // supplying it on that path would clamp what the decision already
          // vetted.
          requiredVCpu:
            overrides?.targetPlatform !== undefined
              ? calculatevCPURequirements(input.utilisationMetrics)
              : undefined,
        },
        eventTrail,
      ),
    };

    if (targetAssessment.target === 'ec2') {
      eventTrail.push(
        'Suggested target is ec2, ending assessment workflow and suggest discussions with AWS specialists...',
      );
      // end the workflow and suggest a consultation with aws sa
      return {
        target: targetAssessment,
        error: {
          code: TARGET_SELECTION_ERRORS.CONTACT_SPECIALIST_EC2,
          message: 'Contact AWS Specialist to discuss Oracle on EC2',
          phase: 'target-selection',
        },
        eventTrail,
      };
    }

    // An *overridden* edition is known before sizing, so reconcile it with the
    // license model now rather than after the downgrade phase: sizing and
    // read-replica pricing both read the license model, and flipping it
    // afterwards would report BYOL against prices computed as License Included.
    // (The computed path cannot be settled this early — `downgradeEdition`
    // needs the sized instance — but it also cannot produce the invalid pair:
    // with License Included it either downgrades to SE2 or raises an error.)
    if (overrides?.edition !== undefined) {
      targetAssessment.licenseModel = reconcileOracleEditionLicense(
        overrides.edition as Edition,
        targetAssessment.licenseModel,
        eventTrail,
      );
    }

    // phase 3: sizing.
    // The engine name carries the edition, and the edition is not settled yet:
    // `downgradeEdition` needs a sized instance to decide whether SE2 can host
    // the workload. So size against the SOURCE edition first, then re-size if
    // the recommendation moves.
    currentPhase = 'sizing';
    const sourceEngineName =
      input.databaseEdition === 'Enterprise Edition'
        ? 'oracle-ee'
        : 'oracle-se2';

    const sizeWith = (engine: string, licenseModel: RdsLicenseModel) =>
      sizeRdsInstance(
        {
          engine,
          version: versionUpgradeAssessment.target,
          region: questionaires.targetAWSRegion,
          utilisationMetrics: input.utilisationMetrics,
          target: targetAssessment.target,
          licenseModel,
          deploymentOption: questionaires.requireMultiAZ
            ? 'Multi-AZ'
            : 'Single-AZ',
          environment: questionaires.environment,
          optimiseForLicense: questionaires.optimiseForLicense,
        },
        eventTrail,
        overrides,
      );

    let sizingAssessment = await sizeWith(
      sourceEngineName,
      targetAssessment.licenseModel,
    );

    // phase 4: edition downgrade assessment.
    // A manual override of the edition is taken as-is, bypassing the downgrade
    // eligibility checks (and their errors).
    currentPhase = 'edition-downgrade';
    let downgradeAssessment: Edition;
    if (overrides?.edition !== undefined) {
      eventTrail.push(`Using overridden edition: ${overrides.edition}`);
      downgradeAssessment = overrides.edition as Edition;
    } else {
      downgradeAssessment = downgradeEdition(
        {
          isLicenseIncluded: targetAssessment.licenseModel === 'li',
          isEnterpriseEdition: input.databaseEdition === 'Enterprise Edition',
          isReadReplicaRequired: questionaires.isReadReplicaRequired,
          recommendedInstance: sizingAssessment,
          stayOnEnterpriseEdition: questionaires.preferEnterpriseEdition,
          oracleDatabaseFeatures: input.featureUsage,
        },
        eventTrail,
      );
    }

    // Safety net for the computed path. The downgrade takes License Included as
    // an *input* (an Enterprise Edition source on License Included is
    // downgraded to SE2, which is how Oracle offers it), and with that license
    // model it either returns SE2 or raises an error — so this cannot currently
    // change anything that sizing has already priced. It stays as a guard in
    // case the downgrade rules grow a path that keeps Enterprise Edition, and
    // it is a no-op for an overridden edition, which was reconciled before
    // sizing above.
    targetAssessment.licenseModel = reconcileOracleEditionLicense(
      downgradeAssessment,
      targetAssessment.licenseModel,
      eventTrail,
    );

    // phase 4b: re-size when the edition decision moved the engine.
    //
    // License Included is an SE2 offering, so an Enterprise source that prefers
    // it is downgraded to SE2 — but sizing had already run on `oracle-ee`, and
    // both `filterInstanceTypes` and `getInstanceSpec` coerce
    // `oracle-ee` + `rds-li` to BYOL (Enterprise has no License Included SKU).
    // The recommendation therefore read "SE2, License Included" while the price
    // beside it was Enterprise BYOL. Re-size against the recommended edition so
    // the quoted price is the price of the thing being recommended.
    // Two rules hold through every branch below:
    //  - the reported edition, license model and price always describe the same
    //    configuration — a recommendation that cannot be ordered is never
    //    returned just because the event trail admits it;
    //  - a manually overridden edition is never silently replaced. Where the
    //    computed path falls back, the override path raises instead, so the
    //    reviewer is told their pinned combination is impossible rather than
    //    quietly given a different one.
    currentPhase = 'sizing';
    const editionWasOverridden = overrides?.edition !== undefined;
    const sourceEdition: Edition =
      sourceEngineName === 'oracle-ee'
        ? 'enterprise-edition'
        : 'standard-edition';
    /**
     * Fall back to the source edition, keeping the sizing already computed
     * against it. That sizing is the right one to keep: it ran on
     * `sourceEngineName`, so its price is the source edition's price, and
     * reconciling the license model keeps the pair one Oracle offers.
     */
    const revertToSourceEdition = (reason: string) => {
      eventTrail.push(reason);
      downgradeAssessment = sourceEdition;
      targetAssessment.licenseModel = reconcileOracleEditionLicense(
        downgradeAssessment,
        targetAssessment.licenseModel,
        eventTrail,
      );
    };
    let engineName = sourceEngineName;
    const recommendedEngineName =
      downgradeAssessment === 'standard-edition' ? 'oracle-se2' : 'oracle-ee';
    if (recommendedEngineName !== sourceEngineName) {
      eventTrail.push(
        `Recommended edition (${downgradeAssessment}) differs from the source edition, so the instance was sized against ${sourceEngineName}; re-sizing against ${recommendedEngineName} so the price matches the recommendation...`,
      );
      // Only the re-size itself is inside the `try`. The SE2-ceiling check
      // below used to sit in here, which forced the catch to tell *its* error
      // apart from a sizing failure — and it did that with
      // `instanceof OracleAssessmentError`, which is exactly what
      // `sizeRdsInstance` throws when no SE2 class is orderable
      // (`NO_INSTANCE_FOUND`). So the most likely re-size failure was rethrown
      // and a record with a perfectly good, already-priced Enterprise sizing
      // failed outright — the opposite of this block's intent. Keeping the
      // deliberate throw out of the `try` removes the need to classify errors
      // at all.
      // The sizing result type, not `RdsInstanceSpec`: `sizeRdsInstance`
      // returns the instance plus its storage and pricing decisions.
      let resized: Awaited<ReturnType<typeof sizeWith>> | undefined;
      try {
        resized = await sizeWith(
          recommendedEngineName,
          targetAssessment.licenseModel,
        );
      } catch (resizeError) {
        if (editionWasOverridden) {
          // Keeping the source-edition sizing would report the reviewer's
          // pinned edition beside a price for a different one, and silently
          // un-pinning it is not ours to do — so the failure propagates.
          throw resizeError;
        }
        // Only "no orderable class" means the recommended edition cannot be
        // sized; anything else (a pricing/API outage, a bug) must not quietly
        // become a different recommendation. The trail records the reason but
        // nothing downstream reads it, so swallowing a transient failure would
        // turn SE2 License Included into Enterprise BYOL with no error anywhere.
        //
        // Classified on the error CODE, not `instanceof OracleAssessmentError`:
        // that class is what `sizeRdsInstance` throws for NO_INSTANCE_FOUND
        // *and* for everything else it raises, which is why the earlier
        // instanceof check rethrew the very case this block exists to absorb.
        if (
          !(resizeError instanceof OracleAssessmentError) ||
          resizeError.code !== SIZING_ERRORS.NO_INSTANCE_FOUND
        ) {
          throw resizeError;
        }
        const message =
          resizeError instanceof Error
            ? resizeError.message
            : String(resizeError);
        // Do not turn a priced recommendation into a failure: keep the sizing
        // that succeeded and move the edition to match it. Reporting
        // "SE2, License Included" next to an Enterprise BYOL price is the exact
        // mismatch this phase exists to remove, so the structured result moves
        // with the price rather than the event trail carrying the discrepancy
        // alone — nothing downstream (the DBC request, the calculator estimate,
        // IaC generation) reads the trail.
        revertToSourceEdition(
          `Unable to re-size against ${recommendedEngineName} (${message}); keeping the ${sourceEngineName} sizing and recommending ${sourceEdition} to match it...`,
        );
      }

      // The re-size picks from a different candidate pool than the one
      // `downgradeEdition` vetted — a different engine means different
      // per-class vCPU accounting and a different set of orderable classes —
      // so the SE2 ceiling has to be re-checked against what came back. The
      // first sizing passing it does not carry over.
      if (resized) {
        if (
          recommendedEngineName === 'oracle-se2' &&
          exceedsStandardEditionLimits(resized)
        ) {
          const breach = `Re-sized instance ${resized.instanceType} (${resized.vCPU} vCPU, ${resized.memoryGiB} GiB) exceeds Standard Edition 2's limits (${STANDARD_EDITION_MAX_VCPU} vCPU / ${STANDARD_EDITION_MAX_MEMORY_GIB} GiB), so SE2 cannot run it`;
          if (editionWasOverridden) {
            // The reviewer pinned Standard Edition 2 (possibly alongside a
            // pinned instance type) for a workload SE2 cannot run. Rewriting
            // their edition *and* its license model behind a trail line is
            // worse than saying so: this is the same contradiction
            // `downgradeEdition` raises on the computed path, so it raises the
            // same actionable error and routes the record for review.
            throw new OracleAssessmentError(
              EDITION_DOWNGRADE_ERRORS.INSTANCE_EXCEEDS_SE_LIMIT,
              `${breach}. The edition was manually overridden to standard-edition, so it was not changed — pin a smaller instance type or override the edition to enterprise-edition.`,
              'sizing',
            );
          }
          // Computed path: recommending SE2 on an instance SE2 cannot run is
          // worse than recommending Enterprise, so fall back.
          revertToSourceEdition(
            `${breach}; recommending ${sourceEdition} on the ${sourceEngineName} sizing instead...`,
          );
        } else {
          sizingAssessment = resized;
          engineName = recommendedEngineName;
        }
      }
    }

    // phase 4c: read-replica sizing. After the edition decision so the replica
    // is priced from the same engine and license model as the master — it used
    // to run before it, and inherited the pre-downgrade engine.
    let readReplica: ReadReplicaSizing | undefined;
    const readReplicaCount = resolveReadReplicaCount(
      questionaires.isReadReplicaRequired,
      questionaires.readReplicaCount,
      overrides?.readReplicaCount,
      eventTrail,
    );
    if (readReplicaCount >= 1) {
      readReplica = await resolveReadReplicaSizing({
        master: sizingAssessment,
        count: readReplicaCount,
        instanceTypeOverride: overrides?.readReplicaInstanceType,
        engine: engineName,
        version: versionUpgradeAssessment.target,
        region: questionaires.targetAWSRegion,
        licenseType: pricingLicenseTypeFor(targetAssessment.licenseModel),
        environment: questionaires.environment,
        eventTrail,
      });
    }

    // phase 5: migration strategy.
    // A manual override of the migration strategy is taken as-is.
    currentPhase = 'migration-decision';
    const dumpSizeGb = input.utilisationMetrics.database?.storage.used;
    let migrationAssessment: OracleMigrationDecisionOutput;
    if (overrides?.migrationStrategy !== undefined) {
      eventTrail.push(
        `Using overridden migration strategy: ${overrides.migrationStrategy}`,
      );
      migrationAssessment =
        overrides.migrationStrategy as OracleMigrationDecisionOutput;
    } else {
      migrationAssessment = migrationDecision(
        {
          databaseEdition:
            input.databaseEdition.toLowerCase() === 'enterprise edition'
              ? 'enterprise-edition'
              : 'standard-edition',
          targetEdition: downgradeAssessment,
          sourcePlatform: input.sourcePlatform,
          sourceVersion: majorVersion,
          targetVersion: versionUpgradeAssessment.target,
          featureUsage: input.featureUsage,
          allTablesHavePk: questionaires.allTableHavePK,
          tableWithoutPk: questionaires.tablesWithoutPK,
          allocatedStorage:
            input.utilisationMetrics.database?.storage.allocated ?? -1,
          storageUsed: input.utilisationMetrics.database?.storage.used ?? -1,
          minimalCutoverDowntimeRequired:
            questionaires.minimalCutoverDowntimeRequired,
          preferGoldenGate: questionaires.preferGoldenGate,
          dumpSizeGb,
          cutoverWindowMinutes: questionaires.cutoverWindowMinutes,
        },
        eventTrail,
      );
    }

    // phase 6: stranded-EBS cost warning (only relevant to the DataPump+DMS
    // strategy; §6.1.4-§6.1.6). The .dmp is staged in the RDS instance's own
    // storage, which RDS cannot shrink after the Import.
    let routeBCostProjection;
    if (migrationAssessment === 'oracle-data-pump-and-aws-dms') {
      if (dumpSizeGb !== undefined) {
        const projection = await projectRouteBCost(
          questionaires.targetAWSRegion,
          dumpSizeGb,
          questionaires.routeBCostThresholdUsd,
          questionaires.routeBRetentionMonths,
        );
        if (projection) {
          routeBCostProjection = {
            strandedGbPerDb: projection.strandedGbPerDb,
            retentionMonths: projection.retentionMonths,
            projectedCostUsd: projection.projectedCostUsd,
            exceedsThreshold: projection.exceedsThreshold,
          };
          eventTrail.push(
            `Route B stranded-EBS projection: $${projection.projectedCostUsd.toFixed(2)} ` +
              `over ${projection.retentionMonths} months` +
              (projection.exceedsThreshold
                ? ' — WARNING: exceeds customer cost threshold.'
                : '.'),
          );
        } else {
          eventTrail.push(
            'Route B cost projection unavailable (no gp3 storage pricing for the target region).',
          );
        }
      }
    }

    console.log({
      versionUpgradeAssessment,
      targetAssessment,
      sizingAssessment,
      downgradeAssessment,
      migrationAssessment,
      routeBCostProjection,
    });

    return {
      versionUpgrade: versionUpgradeAssessment,
      target: targetAssessment,
      sizing: sizingAssessment,
      readReplica,
      edition: downgradeAssessment,
      migration: migrationAssessment,
      routeBCostProjection,
      eventTrail,
    };
  } catch (error) {
    if (error instanceof OracleAssessmentError) {
      // Return partial result with error information
      return {
        error: {
          code: error.code,
          message: error.message,
          phase: error.phase,
        },
        eventTrail,
      };
    }
    // Unexpected error (e.g. a transient AWS SDK failure during sizing). Report
    // it as a standard error result carrying the phase in flight and the trail
    // accumulated so far, so the reviewer can see how far the assessment got
    // rather than an opaque empty-trail UNKNOWN_ERROR.
    const message = error instanceof Error ? error.message : String(error);
    eventTrail.push(`Unexpected error during ${currentPhase}: ${message}`);
    return {
      error: {
        // Keep the existing UNKNOWN_ERROR code so the assessment BPMN still
        // routes this to the "Review with AWS Specialist" task; the fix here is
        // that the phase and accumulated trail are now populated.
        code: 'UNKNOWN_ERROR',
        message,
        phase: currentPhase,
      },
      eventTrail,
    };
  }
}
