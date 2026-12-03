/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import type {
  Edition,
  MaxCapacity,
  OracleUtilisationMetrics,
  RdsLicenseModel,
  RdsPlatform,
  TargetAssessmentResult,
} from '../types';
import { OracleAssessmentError, TARGET_SELECTION_ERRORS } from './errors';
import {
  calculateIOPSRequirements,
  calculateMemoryRequirements,
  calculateStorageSize,
  calculateThroughputRequirements,
  calculatevCPURequirements,
} from './sizing-rds';

import { RAC_FEATURE_USAGE, rdsOracleConfig, usesRacFeature } from './config';

/**
 * Maximum vCPU Amazon RDS offers Oracle License Included on. Enforced by
 * `decideTarget` as a specialist-routed error, and by
 * `resolveOracleLicenseModel` (as a narrowing to BYOL) on the override path
 * where that decision is bypassed.
 */
const LICENSE_INCLUDED_MAX_VCPU = 16;

interface TargetAssessmentInput {
  needsOsLevelOrSysAccess: boolean;
  version: string;
  /**
   * Whether the TARGET database has to run RAC — the "RAC required"
   * questionnaire answer. Independent of whether the source runs RAC today
   * (`featureUsage`), and takes precedence over it: a RAC source being
   * consolidated onto a single instance answers No, and a single-instance
   * source that needs RAC on the target answers Yes.
   */
  racRequired: boolean;
  featureUsage: string[];
  preferLicenseIncluded: boolean;
  utilisationMetrics: OracleUtilisationMetrics;
}

function decideTarget(
  input: TargetAssessmentInput,
  eventTrail: string[],
): TargetAssessmentResult {
  eventTrail.push('Starting target assessment...');
  // phase 1: access requirement assessment
  eventTrail.push(
    'Checking if OS level or system access is required for the application...',
  );

  if (input.needsOsLevelOrSysAccess) {
    eventTrail.push(
      'OS level or system access is required, suggesting EC2 with specialist SA consultation...',
    );
    return { target: 'ec2', licenseModel: 'byol' };
  } else {
    eventTrail.push(
      'No OS level or system access required, proceeding with feature compatibility check...',
    );
    // phase 3: feature compatibility check
    return checkFeatureCompatibility(input, eventTrail);
  }
}

function capacityAssessmentForRds(
  input: TargetAssessmentInput,
  eventTrail: string[],
): TargetAssessmentResult {
  eventTrail.push('Assessing capacity for RDS...');
  if (isWithinRdsCapacity(input, rdsOracleConfig.rdsMaxCapacity)) {
    eventTrail.push('Capacity is within RDS limits, proceeding with RDS...');
    if (input.preferLicenseIncluded) {
      eventTrail.push(
        'License included preferred, checking if vCPU limit is met...',
      );
      if (
        calculatevCPURequirements(input.utilisationMetrics) <=
        LICENSE_INCLUDED_MAX_VCPU
      ) {
        eventTrail.push(
          'vCPU limit is met, proceeding with RDS License Included...',
        );
        return { target: 'rds', licenseModel: 'li' };
      } else {
        eventTrail.push(
          'vCPU limit exceeded, suggesting discussion with AWS DB Specialist SA...',
        );
        throw new OracleAssessmentError(
          TARGET_SELECTION_ERRORS.LICENSE_INCLUDED_VCPU_LIMIT,
          `RDS License Included not available for instances with more than ${LICENSE_INCLUDED_MAX_VCPU} vCPUs, contact AWS DB specialist to discuss`,
          'target-selection',
        );
      }
    } else {
      eventTrail.push('BYOL preferred, proceeding with RDS BYOL...');
      return { target: 'rds', licenseModel: 'byol' };
    }
  }
  eventTrail.push('Capacity exceeds RDS limits, suggesting EC2...');
  return { target: 'ec2', licenseModel: 'byol' };
}

function checkFeatureCompatibility(
  input: TargetAssessmentInput,
  eventTrail: string[],
): TargetAssessmentResult {
  // Whether the TARGET needs RAC is the questionnaire's answer, not the
  // source's feature usage: the answer takes precedence either way round.
  eventTrail.push(
    `Source ${
      usesRacFeature(input.featureUsage) ? 'uses' : 'does not use'
    } RAC; RAC on the target is ${input.racRequired ? 'required' : 'not required'}...`,
  );
  if (input.racRequired) {
    eventTrail.push(
      'RAC is required on the target, which RDS does not offer — suggesting discussion with AWS DB Specialist SA...',
    );
    throw new OracleAssessmentError(
      TARGET_SELECTION_ERRORS.CONTACT_SPECIALIST_RAC,
      'Contact AWS DB Specialist SA to discuss',
      'target-selection',
    );
  }

  eventTrail.push(
    'Checking if any unsupported features are used by the application...',
  );
  // RAC is one of the RDS-unsupported features, but the target is not keeping
  // it (racRequired is false here), so it is not what blocks RDS — every other
  // unsupported feature still is.
  const blockingFeatures = rdsOracleConfig.rdsUnsupportedFeatures.filter(
    (x) => x !== RAC_FEATURE_USAGE && input.featureUsage.includes(x),
  );
  if (blockingFeatures.length > 0) {
    eventTrail.push(
      `Unsupported features detected ${blockingFeatures.join(', ')}`,
    );
    eventTrail.push(
      'Unsupported features detected, suggesting EC2 with specialist SA consultation...',
    );
    return { target: 'ec2', licenseModel: 'byol' };
  } else {
    eventTrail.push(
      'All features are supported, proceeding with RDS assessment...',
    );
    return capacityAssessmentForRds(input, eventTrail);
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
  const iopsRequirement = calculateIOPSRequirements(
    undefined,
    input.utilisationMetrics,
  );
  const storageRequirement = calculateStorageSize(input.utilisationMetrics);
  const throughputRequirement = calculateThroughputRequirements(
    undefined,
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
 * Clamp a license model to one Oracle on AWS actually offers.
 *
 * Applied to **every** path — `decideTarget`'s own result as well as a manual
 * `recTargetPlatform` / `recLicenseModel` override — because the two enforce
 * different subsets of Oracle's licensing rules: `decideTarget` checks the
 * License Included vCPU ceiling but not the edition, and the override path
 * bypasses the decision entirely. The vCPU ceiling stays in `decideTarget`
 * (where it raises an actionable specialist error); this clamp covers the rules
 * that are a property of the engine rather than of the sizing.
 *
 * Three Oracle constraints the caller cannot be relied on to know:
 * - **BYOM does not exist for Oracle.** It is SQL Server's License Mobility
 *   model. A `byom` value can arrive from an explicit `recLicenseModel` edit or
 *   from a legacy `rds-byom` platform value (which normalizes to RDS Custom +
 *   BYOM), and would be reported on the recommendation and forwarded to the DBC
 *   request as an Oracle+BYOM pair that does not exist.
 * - **RDS Custom for Oracle is BYOL-only** — there is no License Included
 *   media, so a `li` value finds no price row for the Custom SKUs.
 * - **License Included caps at 16 vCPU.** `decideTarget` raises an actionable
 *   specialist error for that, but a `recTargetPlatform` override bypasses the
 *   decision entirely, so the ceiling is also enforced here (by narrowing to
 *   BYOL rather than failing a record the reviewer deliberately pinned) when
 *   the caller supplies the requirement.
 *
 * Deliberately **not** keyed on the source edition. License Included is an SE2
 * offering, but an Enterprise Edition *source* can still be recommended it:
 * that is precisely the input `downgradeEdition` uses to move the target edition
 * to SE2. Clamping here on the source edition cut off the EE → SE2 downgrade
 * entirely. The target edition is reconciled with the license model after the
 * downgrade decision instead — see `getOracleAssessment`.
 *
 * Each clamp is recorded on the event trail, so a reviewer sees that the
 * license model was narrowed and why, rather than silently getting a different
 * one than the questionnaire or their override implied.
 */
function resolveOracleLicenseModel(
  input: {
    platform: RdsPlatform;
    requested?: RdsLicenseModel;
    preferLicenseIncluded: boolean;
    /**
     * vCPU requirement, when known. Supplied on the override path, where
     * `decideTarget` (and with it the License Included ceiling) never ran.
     */
    requiredVCpu?: number;
  },
  eventTrail: string[],
): RdsLicenseModel {
  if (input.requested === 'byom') {
    eventTrail.push(
      'Requested license model is BYOM, which Oracle does not offer (it is SQL Server-only); using BYOL instead...',
    );
    return 'byol';
  }

  const wantsLicenseIncluded =
    input.requested === 'li' ||
    (input.requested === undefined && input.preferLicenseIncluded);

  if (wantsLicenseIncluded && input.platform !== 'rds') {
    eventTrail.push(
      `License Included is not offered by ${input.platform === 'rds-custom' ? 'RDS Custom for Oracle (BYOL only)' : 'Oracle on EC2'}; using BYOL instead...`,
    );
    return 'byol';
  }

  if (
    wantsLicenseIncluded &&
    input.requiredVCpu !== undefined &&
    input.requiredVCpu > LICENSE_INCLUDED_MAX_VCPU
  ) {
    eventTrail.push(
      `License Included is not offered for Oracle above ${LICENSE_INCLUDED_MAX_VCPU} vCPU (requirement is ${input.requiredVCpu.toFixed(1)}); using BYOL instead...`,
    );
    return 'byol';
  }

  if (input.requested !== undefined) return input.requested;

  if (input.preferLicenseIncluded) {
    eventTrail.push(
      'License Included preferred and available for this platform; using License Included...',
    );
    return 'li';
  }
  return 'byol';
}

/**
 * Reconcile the recommended edition with the license model, after the edition
 * downgrade has run.
 *
 * License Included is a Standard Edition 2 offering. The downgrade step takes
 * License Included as its *input* (an EE source on License Included is
 * downgraded to SE2), but it can decline — the instance may exceed SE2's limits,
 * the customer may have asked to stay on Enterprise, or an Enterprise-only
 * feature may be in use. When it declines, the recommendation would otherwise
 * pair Enterprise Edition with License Included, which Oracle does not offer.
 */
function reconcileOracleEditionLicense(
  edition: Edition,
  licenseModel: RdsLicenseModel,
  eventTrail: string[],
): RdsLicenseModel {
  if (edition === 'enterprise-edition' && licenseModel === 'li') {
    eventTrail.push(
      'Recommended edition stayed on Enterprise Edition, which Oracle does not offer with License Included; recording the license model as BYOL...',
    );
    return 'byol';
  }
  return licenseModel;
}

export {
  decideTarget as decideOracleTarget,
  reconcileOracleEditionLicense,
  resolveOracleLicenseModel,
};
export type { TargetAssessmentInput };
