/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import type {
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
      if (calculatevCPURequirements(input.utilisationMetrics) <= 16) {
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
          'RDS License Included not available for instances with more than 16 vCPUs, contact AWS DB specialist to discuss',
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
 * - **License Included is Standard Edition 2 only.** An Enterprise Edition
 *   source priced as License Included looks up a SKU that is not published.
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
    isEnterpriseEdition: boolean;
  },
  eventTrail: string[],
): RdsLicenseModel {
  const licenseIncludedAvailable =
    input.platform === 'rds' && !input.isEnterpriseEdition;

  if (input.requested === 'byom') {
    eventTrail.push(
      'Requested license model is BYOM, which Oracle does not offer (it is SQL Server-only); using BYOL instead...',
    );
    return 'byol';
  }

  if (input.requested === 'li' && !licenseIncludedAvailable) {
    eventTrail.push(
      input.platform === 'rds'
        ? 'License Included is offered for Oracle on Standard Edition 2 only; using BYOL for this Enterprise Edition source instead...'
        : 'License Included is not offered by RDS Custom for Oracle (BYOL only); using BYOL instead...',
    );
    return 'byol';
  }

  if (input.requested !== undefined) return input.requested;

  // No explicit license-model override: fall back to the questionnaire
  // preference, but only where License Included is actually offered.
  if (input.preferLicenseIncluded && licenseIncludedAvailable) {
    eventTrail.push(
      'License Included preferred and available for this platform/edition; using License Included...',
    );
    return 'li';
  }
  if (input.preferLicenseIncluded) {
    eventTrail.push(
      'License Included preferred but not offered for this platform/edition; using BYOL...',
    );
  }
  return 'byol';
}

export { decideTarget as decideOracleTarget, resolveOracleLicenseModel };
export type { TargetAssessmentInput };
