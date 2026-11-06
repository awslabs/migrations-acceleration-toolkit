/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { EDITION_DOWNGRADE_ERRORS, OracleAssessmentError } from './errors';

import type { Edition } from '../types';
import { RdsInstanceSpec } from '../types';

interface DownGradeEditionInput {
  isLicenseIncluded: boolean;
  isEnterpriseEdition: boolean;
  recommendedInstance: RdsInstanceSpec;
  oracleDatabaseFeatures: string[];
  isReadReplicaRequired: boolean;
  stayOnEnterpriseEdition?: boolean;
}

function downgradeEdition(
  input: DownGradeEditionInput,
  eventTrail: string[],
): Edition {
  eventTrail.push('Checking if edition can be downgraded...');

  if (!input.isEnterpriseEdition) {
    eventTrail.push(
      'Instance is not enterprise edition, no downgrade needed, staying on standard edition...',
    );
    return 'standard-edition';
  }
  eventTrail.push(
    'Source edition is Enterprise Edition, checking for eligibility...',
  );

  const isElligibleForDowngrade = checkApplicability(
    input.isLicenseIncluded,
    input.isEnterpriseEdition,
  );

  if (!isElligibleForDowngrade) {
    const reasons: string[] = [];
    if (!input.isLicenseIncluded) {
      reasons.push('license is BYOL (not license-included)');
    }
    eventTrail.push(
      `Instance not eligible for downgrade: ${reasons.join(', ')}. Staying on enterprise edition...`,
    );
    return 'enterprise-edition';
  }

  const isRecommendInstanceValid = validateInstanceSize(
    input.recommendedInstance,
    input.stayOnEnterpriseEdition,
  );

  if (!isRecommendInstanceValid) {
    eventTrail.push(
      `Recommended instance size exceeds standard edition limits (vCPU: ${input.recommendedInstance.vCPU} > ${STANDARD_EDITION_MAX_VCPU} or memory: ${input.recommendedInstance.memoryGiB}GB > ${STANDARD_EDITION_MAX_MEMORY_GIB}GB). Staying on enterprise edition...`,
    );
    return 'enterprise-edition';
  }

  checkEnterpriseEditionUsage(
    input.oracleDatabaseFeatures,
    eventTrail,
    input.stayOnEnterpriseEdition,
  );

  checkReadReplicaRequirements(
    input.isReadReplicaRequired,
    eventTrail,
    input.stayOnEnterpriseEdition,
  );

  return 'standard-edition';
}

function checkApplicability(
  isLicenseInclude: boolean,
  isEnterpriseEdition: boolean,
): boolean {
  return isEnterpriseEdition && isLicenseInclude;
}

/**
 * Amazon RDS for Oracle Standard Edition 2 instance ceiling.
 *
 * The vCPU bound coincides with the License Included ceiling in
 * `target-selection.ts` (`LICENSE_INCLUDED_MAX_VCPU`) because License Included
 * *is* an SE2 offering — same limit reached from two directions, kept separate
 * because they answer different questions (can this edition run it / is this
 * license model offered for it).
 */
const STANDARD_EDITION_MAX_VCPU = 16;
const STANDARD_EDITION_MAX_MEMORY_GIB = 128;

/** Whether an instance is too large for Standard Edition 2 to run. */
function exceedsStandardEditionLimits(instance: {
  vCPU: number;
  memoryGiB: number;
}): boolean {
  return (
    instance.vCPU > STANDARD_EDITION_MAX_VCPU ||
    instance.memoryGiB > STANDARD_EDITION_MAX_MEMORY_GIB
  );
}

/**
 * Whether the instance is within SE2's limits.
 *
 * Returns `false` — rather than throwing — when the workload is too big for SE2
 * but the reviewer asked to stay on Enterprise: that is not an error, it is the
 * answer, and `downgradeEdition` turns it into an Enterprise recommendation.
 *
 * It used to return `true` in that case, which made the
 * `!isRecommendInstanceValid` branch in `downgradeEdition` unreachable and sent
 * an oversized workload on to `return 'standard-edition'` — recommending SE2
 * for an instance SE2 cannot run, for the very records whose questionnaire said
 * "prefer Enterprise".
 */
function validateInstanceSize(
  instance: RdsInstanceSpec,
  stayOnEnterpriseEdition?: boolean,
): boolean {
  if (exceedsStandardEditionLimits(instance)) {
    if (stayOnEnterpriseEdition) {
      return false;
    }

    throw new OracleAssessmentError(
      EDITION_DOWNGRADE_ERRORS.INSTANCE_EXCEEDS_SE_LIMIT,
      `Selected instance vCPU ${instance.vCPU} and/or memory ${instance.memoryGiB} exceeded standard edition limit`,
      'edition-downgrade',
    );
  }
  return true;
}

function checkEnterpriseEditionUsage(
  oracleDatabaseFeatures: string[],
  eventTrail: string[],
  stayOnEnterprise?: boolean,
): void {
  if (oracleDatabaseFeatures.length > 0) {
    eventTrail.push(
      `Enterprise-only features in use: ${oracleDatabaseFeatures.join(', ')}`,
    );
    console.log(`Enterprise only features in use`); //todo: in the decision doc, we need to provide impact analysis for each feature, where is this coming from?

    if (stayOnEnterprise === true) {
      eventTrail.push(`User chose to stay on enterprise edition`);
      console.log(`User chose to stay on enterprise edition`);
      return;
    }

    eventTrail.push(
      `Unable to downgrade: ${oracleDatabaseFeatures.length} enterprise-only feature(s) detected`,
    );
    console.log(`Unable to downgrade with enterprise only feature in use...`);
    throw new OracleAssessmentError(
      EDITION_DOWNGRADE_ERRORS.ENTERPRISE_FEATURE_IN_USE,
      'Enterprise only feature in use',
      'edition-downgrade',
    );
  }
}

function checkReadReplicaRequirements(
  isReadReplicaRequired: boolean,
  eventTrail: string[],
  stayOnEnterprise?: boolean,
): void {
  console.log(`Checking read replica requirements...`);
  if (isReadReplicaRequired) {
    eventTrail.push(
      'Read replica requirement detected (requires enterprise edition)',
    );
    console.log(`Read replica requirement detected`);

    if (stayOnEnterprise === true) {
      eventTrail.push(`User chose to stay on enterprise edition`);
      return;
    }

    eventTrail.push(
      `Unable to downgrade: read replicas are only supported on enterprise edition`,
    );
    throw new OracleAssessmentError(
      EDITION_DOWNGRADE_ERRORS.READ_REPLICA_REQUIRES_EE,
      'Enterprise edition required to enable read replica',
      'edition-downgrade',
    );
  }
}

export {
  downgradeEdition,
  exceedsStandardEditionLimits,
  STANDARD_EDITION_MAX_MEMORY_GIB,
  STANDARD_EDITION_MAX_VCPU,
};
export type { DownGradeEditionInput };
