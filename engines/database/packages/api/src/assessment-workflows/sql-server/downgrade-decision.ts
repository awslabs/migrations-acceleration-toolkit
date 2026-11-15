/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { DeploymentEnvironment, SqlServerEdition } from '../types';

import { EDITION_DOWNGRADE_ERRORS, SqlServerAssessmentError } from './error';

import { sqlServerConfig } from './config';

// SQL Server 2019 major version. From this version onwards an instance is
// considered "2019 or newer" and no upgrade plan is required.
const SQL_SERVER_2019_MAJOR_VERSION = 15;

interface DownGradeEditionInput {
  currentEdition: SqlServerEdition;
  isReadReplicaRequired: boolean;
  rebuildingIndexesOnline: boolean;
  isUpgradeTo2019OrNewerPlanned: boolean;
  /** Assessed target major version (already reflects any planned upgrade). */
  targetVersion: number;
  sqlServerDatabaseFeatures: string[];
  /**
   * Sized vCPU/memory *requirements* (not a concrete instance). The edition
   * decision runs before instance selection so the recommended (post-downgrade)
   * edition drives the pricing SKU — pricing an Enterprise-sourced but
   * Standard-downgraded workload at the Standard rate rather than the Enterprise
   * rate. These are the edition-independent requirements the instance will be
   * sized against; if they already exceed Standard Edition's envelope the
   * workload must stay on Enterprise.
   */
  requiredVCPU: number;
  requiredMemoryGiB: number;
}

/**
 * Recommend Developer Edition for a non-prod paid-edition (Standard/Enterprise)
 * source — it carries the full Enterprise feature set at no SQL Server licence
 * cost. Returns undefined otherwise (including for an already-Developer source),
 * leaving the normal downgrade decision to run.
 */
function recommendDeveloperForNonProd(
  currentEdition: SqlServerEdition,
  environment: DeploymentEnvironment | undefined,
  eventTrail: string[],
): SqlServerEdition | undefined {
  if (environment !== 'non-prod') {
    return undefined;
  }
  if (
    currentEdition === 'standard-edition' ||
    currentEdition === 'enterprise-edition'
  ) {
    eventTrail.push(
      `Non-production environment with ${currentEdition} source; recommending Developer Edition (free licence, full Enterprise feature set)...`,
    );
    return 'developer-edition';
  }
  return undefined;
}

function downgradeEdition(
  input: DownGradeEditionInput,
  eventTrail: string[],
): SqlServerEdition {
  eventTrail.push('Checking if edition can be downgraded...');
  if (input.currentEdition !== 'enterprise-edition') {
    eventTrail.push(
      `Current edition is ${input.currentEdition}, skipping downgrade edition workflow...`,
    );
    return input.currentEdition;
  }

  eventTrail.push('Checking if instance is within standard edition limits...');
  if (input.requiredVCPU > 48 || input.requiredMemoryGiB > 128) {
    eventTrail.push(
      `Sizing requirements exceed standard edition limits (vCPU: ${input.requiredVCPU} > 48 or memory: ${input.requiredMemoryGiB}GB > 128GB). Recommending enterprise edition...`,
    );

    return 'enterprise-edition';
  }

  eventTrail.push(
    'Instance is within standard edition limits, checking enterprise features usage...',
  );

  // Source resiliency features that RDS implements itself are recorded in the
  // trail and then disregarded, so a reviewer can see they were considered
  // rather than missed.
  const rdsManagedFeaturesInUse =
    sqlServerConfig.rdsManagedResiliencyFeatures.filter((x) =>
      input.sqlServerDatabaseFeatures.includes(x),
    );
  if (rdsManagedFeaturesInUse.length > 0) {
    eventTrail.push(
      `Source resiliency features provided by RDS itself: ${rdsManagedFeaturesInUse.join(', ')}. RDS Multi-AZ offers these on enterprise, standard and web edition with no additional licensing, so they do not drive the edition decision...`,
    );
  }

  let enterpriseFeaturesInUse = sqlServerConfig.enterpriseLevelFeatures.some(
    (x) => input.sqlServerDatabaseFeatures.includes(x),
  );

  if (enterpriseFeaturesInUse) {
    eventTrail.push(
      `Enterprise-only features in use: ${sqlServerConfig.enterpriseLevelFeatures.filter((x) => input.sqlServerDatabaseFeatures.includes(x)).join(', ')}`,
    );
  } else {
    eventTrail.push(
      'No enterprise level features in use, checking rebuilding indexes online preference...',
    );
  }

  if (input.rebuildingIndexesOnline) {
    eventTrail.push('Customer preference indicates rebuilding indexes online');
    enterpriseFeaturesInUse =
      enterpriseFeaturesInUse || input.rebuildingIndexesOnline;
  }

  if (enterpriseFeaturesInUse) {
    // If the target is already SQL Server 2019 or newer (either the instance
    // is already on 2019+, or an upgrade to 2019+ is planned) the enterprise
    // features are supported, so recommend staying on enterprise edition.
    const isTarget2019OrNewer =
      input.targetVersion >= SQL_SERVER_2019_MAJOR_VERSION;
    if (isTarget2019OrNewer || input.isUpgradeTo2019OrNewerPlanned) {
      eventTrail.push(
        'Target is SQL Server 2019 or newer, enterprise features supported, suggesting enterprise edition...',
      );
      return 'enterprise-edition';
    } else {
      throw new SqlServerAssessmentError(
        EDITION_DOWNGRADE_ERRORS.ENTERPRISE_FEATURES_NO_UPGRADE_PLAN,
        'Enterprise features in use but no upgrade to 2019+ planned, contact AWS specialist',
        'edition-downgrade',
      );
    }
  }

  eventTrail.push(
    'Enterprise features not in use, checking read replica requirement...',
  );
  if (input.isReadReplicaRequired) {
    eventTrail.push(
      'Read replica required, recommending enterprise edition...',
    );
    return 'enterprise-edition';
  }

  eventTrail.push(
    'No constraints detected, downgrading to standard edition...',
  );
  return 'standard-edition';
}

export { downgradeEdition, recommendDeveloperForNonProd };
