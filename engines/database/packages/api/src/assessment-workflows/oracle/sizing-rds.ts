/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import {
  DeploymentEnvironmentSchema,
  OracleUtilisationMetrics,
  RecommendationOverrides,
  SizeRdsInstanceInput,
  StorageType,
  pricingLicenseTypeFor,
} from '../types';
import {
  MAX_TOTAL_STORAGE_TIB,
  StorageCapacityExceededError,
  clampStorageToRdsMinimum,
  planStorageVolumes,
} from '../storage-volume-planner';
import { OracleAssessmentError, SIZING_ERRORS } from './errors';
import {
  filterInstanceTypes,
  getInstanceSpec,
  selectBestInstance,
} from '../rds-client';

function calculatevCPURequirements(
  utilisationMetrics: OracleUtilisationMetrics,
  eventTrail?: string[],
): number {
  eventTrail?.push('Calculating vCPU requirements...');
  if (
    !utilisationMetrics.database ||
    utilisationMetrics.database.cpu.average === 0 ||
    utilisationMetrics.database.cpu.max === 0
  ) {
    eventTrail?.push(
      'No database metrics available, using instance vCPU count...',
    );
    return utilisationMetrics.instance.vCPUCount * 0.75;
  }

  eventTrail?.push(
    'Database CPU metrics available, using database CPU metrics...',
  );

  const dbLevelCPURequirement = Math.max(
    utilisationMetrics.database.cpu.average,
    utilisationMetrics.database.cpu.max,
  );

  const instanceLevelCPURequirement = Math.max(
    utilisationMetrics.instance.cpu.average,
    utilisationMetrics.instance.cpu.max,
  );

  return Math.min(dbLevelCPURequirement, instanceLevelCPURequirement);
}

function calculateMemoryRequirements(
  input: OracleUtilisationMetrics,
  eventTrail?: string[],
): number {
  eventTrail?.push('Calculating memory requirements...');
  if (!input.database || input.database.memory.sgaAndPga === 0) {
    eventTrail?.push('No database metrics available, using instance memory...');
    return input.instance.memory.total * 0.9;
  }

  if (input.instance.racCluster) {
    eventTrail?.push(
      'RAC cluster detected, adjusting memory calculation for RAC...',
    );
    return (
      (input.database.memory.sgaAndPga / input.instance.nodes) *
      (1 + 0.2 * (input.instance.nodes - 1))
    );
  } else {
    eventTrail?.push('Single instance detected, using SGA and PGA values...');
    return input.database.memory.sgaAndPga;
  }
}

function calculateThroughputRequirements(
  eventTrail?: string[],
  input?: OracleUtilisationMetrics,
): number {
  eventTrail?.push('Calculating throughput requirements...');
  if (!input) {
    eventTrail?.push('No input metrics available...');
    return 0;
  }

  if (input.database?.throughput) {
    eventTrail?.push(
      'Database throughput metrics available, using database throughput metrics...',
    );
    return Math.max(
      input.database?.throughput.average,
      input.database?.throughput.max,
    );
  } else {
    eventTrail?.push(
      'No database throughput metrics available, using instance throughput metrics...',
    );
    return Math.max(
      input.instance.throughput.average,
      input.instance.throughput.max,
    );
  }
}

function calculateIOPSRequirements(
  eventTrail?: string[],
  input?: OracleUtilisationMetrics,
): number {
  eventTrail?.push('Calculating IOPS requirements...');
  if (!input) {
    eventTrail?.push('No input metrics available...');
    return 0;
  }

  if (input.database?.iops) {
    eventTrail?.push('Database IOPS metrics available...');
    return Math.max(input.database.iops.average, input.database.iops.max);
  } else {
    eventTrail?.push('Using instance IOPS metrics...');
    return Math.max(input.instance.iops.average, input.instance.iops.max);
  }
}

function selectStorageType(
  eventTrail: string[],
  input?: OracleUtilisationMetrics,
): StorageType {
  eventTrail.push('Selecting storage type...');
  if (!input) {
    eventTrail.push('No input metrics available, defaulting to gp3...');
    return 'gp3';
  }

  const iops = input?.database?.iops
    ? input.database.iops.max
    : input.instance.iops.max;

  const throughput = input?.database?.throughput
    ? input.database.throughput.max
    : input.instance.throughput.max;

  if (iops < 64000 && throughput < 4000) {
    eventTrail.push('iops < 64k and throughput < 4k, select gp3 storage');
    return 'gp3';
  }
  if (
    iops >= 64000 &&
    iops < 256000 &&
    throughput >= 4000 &&
    throughput < 16000
  ) {
    eventTrail.push('iops >= 64k and throughput >= 4k, select io2 storage');
    return 'io2';
  }

  eventTrail.push(
    'Unable to select a storage type that meets the requirements, ending the workflow',
  );
  throw new OracleAssessmentError(
    SIZING_ERRORS.STORAGE_TYPE_NOT_FOUND,
    'Unable to select a storage type that meets the requirements',
    'sizing',
  );
}

// Returns storage requirement in GiB
function calculateStorageSize(
  input: OracleUtilisationMetrics,
  eventTrail?: string[],
): number {
  eventTrail?.push('Calculating storage size...');

  const rawDbSizeGiB = input.database
    ? Math.max(input.database.storage.allocated, input.database.storage.used)
    : input.instance.totalStorage;

  if (rawDbSizeGiB / 1024 > MAX_TOTAL_STORAGE_TIB) {
    eventTrail?.push(
      `Storage size (${(rawDbSizeGiB / 1024).toFixed(1)} TiB) exceeds RDS maximum limit of ${MAX_TOTAL_STORAGE_TIB} TiB, suggesting discussion with AWS DB Specialist SA, ending the workflow...`,
    );
    throw new OracleAssessmentError(
      SIZING_ERRORS.STORAGE_EXCEEDS_LIMIT,
      `Storage size exceeds RDS maximum limit of ${MAX_TOTAL_STORAGE_TIB} TiB, arrange a discussion with AWS DB Specialist SA`,
      'sizing',
    );
  }

  const rightSizedGiB = input.database
    ? Math.max(
        input.database.storage.allocated * 0.8,
        input.database.storage.used,
      )
    : input.instance.totalStorage;

  // Report the right-sized requirement as-is. The orderable minimum for the
  // chosen storage option is applied later, from the API, once the instance
  // class is known -- see clampStorageToRdsMinimum.
  const storageGiB = rightSizedGiB;
  eventTrail?.push(`Storage requirement is ${storageGiB} GiB`);
  return storageGiB;
}

async function sizeRdsInstance(
  input: SizeRdsInstanceInput,
  eventTrail: string[],
  overrides?: RecommendationOverrides,
) {
  eventTrail.push('Sizing RDS instance...');
  const vCPURequirement = calculatevCPURequirements(
    input.utilisationMetrics as OracleUtilisationMetrics,
    eventTrail,
  );

  const memoryRequirement = calculateMemoryRequirements(
    input.utilisationMetrics as OracleUtilisationMetrics,
    eventTrail,
  );

  // Storage levers: honor manual overrides, otherwise compute from metrics.
  const throughputRequirement =
    overrides?.storageThroughputMiBps ??
    calculateThroughputRequirements(
      eventTrail,
      input.utilisationMetrics as OracleUtilisationMetrics,
    );
  if (overrides?.storageThroughputMiBps !== undefined) {
    eventTrail.push(
      `Using overridden provisioned throughput: ${throughputRequirement} MiB/s`,
    );
  }

  const iopsRequirement =
    overrides?.storageIOPS ??
    calculateIOPSRequirements(
      eventTrail,
      input.utilisationMetrics as OracleUtilisationMetrics,
    );
  if (overrides?.storageIOPS !== undefined) {
    eventTrail.push(`Using overridden provisioned IOPS: ${iopsRequirement}`);
  }

  const storageType =
    overrides?.storageType ??
    selectStorageType(
      eventTrail,
      input.utilisationMetrics as OracleUtilisationMetrics,
    );
  if (overrides?.storageType !== undefined) {
    eventTrail.push(`Using overridden storage type: ${storageType}`);
  }

  const requestedStorageGiB =
    overrides?.storageSizeGB ??
    calculateStorageSize(
      input.utilisationMetrics as OracleUtilisationMetrics,
      eventTrail,
    );
  if (overrides?.storageSizeGB !== undefined) {
    eventTrail.push(
      `Using overridden storage size: ${requestedStorageGiB} GiB`,
    );
  }

  // No limit can be applied yet: the instance class is unresolved, so its
  // orderable options have not been fetched. The API-sourced minimums are
  // applied after selection, below.
  let storageGiB = requestedStorageGiB;

  // Instance class: honor a manual override by looking up that exact class,
  // otherwise filter + rank candidates as usual.
  let targetInstanceType;
  if (overrides?.instanceType !== undefined) {
    eventTrail.push(
      `Using overridden instance type: ${overrides.instanceType}, re-deriving its specs and pricing...`,
    );
    const spec = await getInstanceSpec(overrides.instanceType, {
      engine: input.engine,
      engineVersion: input.version,
      licenseType: pricingLicenseTypeFor(input.licenseModel),
      minIOPS: iopsRequirement,
      minMemoryGiB: memoryRequirement,
      minStorageGiB: storageGiB,
      minThroughput: throughputRequirement,
      minvCPU: vCPURequirement,
      region: input.region,
      storageType,
      deploymentOption: input.deploymentOption,
      environment: input.environment,
    });
    if (!spec) {
      eventTrail.push(
        `Overridden instance type ${overrides.instanceType} is not orderable for this engine/version/region, ending the workflow...`,
      );
      throw new OracleAssessmentError(
        SIZING_ERRORS.NO_INSTANCE_FOUND,
        `Overridden instance type ${overrides.instanceType} is not available for the selected engine, version and region`,
        'sizing',
      );
    }
    targetInstanceType = spec;
  } else {
    if (input.environment === DeploymentEnvironmentSchema.enum.prod) {
      eventTrail.push(
        'Production environment detected, excluding burstable (T-class) instances from candidates...',
      );
    }

    eventTrail.push(
      `Filtering instance types based on the following criteria: vCPU: ${vCPURequirement}, Memory: ${memoryRequirement} GiB, Storage: ${storageGiB} GiB, Throughput: ${throughputRequirement} MiB/s, IOPS: ${iopsRequirement}, Storage Type: ${storageType}`,
    );

    const instanceTypes = await filterInstanceTypes({
      engine: input.engine,
      engineVersion: input.version,
      licenseType: pricingLicenseTypeFor(input.licenseModel),
      minIOPS: iopsRequirement,
      minMemoryGiB: memoryRequirement,
      minStorageGiB: storageGiB,
      minThroughput: throughputRequirement,
      minvCPU: vCPURequirement,
      region: input.region,
      storageType,
      deploymentOption: input.deploymentOption,
      environment: input.environment,
    });

    if (instanceTypes.length === 0) {
      eventTrail.push(
        'No matching instance types found, ending the workflow...',
      );
      throw new OracleAssessmentError(
        SIZING_ERRORS.NO_INSTANCE_FOUND,
        'Unable to size RDS instance',
        'sizing',
      );
    }

    // Select the best instance based on the optimiseForLicense strategy
    const optimiseForLicense = input.optimiseForLicense ?? false;
    targetInstanceType = selectBestInstance(
      instanceTypes,
      optimiseForLicense,
      eventTrail,
    );
  }

  const chosenStorage = targetInstanceType.storageOptions.find(
    (s) => s.storageType === storageType,
  );

  // The instance class is now known, so its orderable options carry the
  // authoritative MinStorageSize and MaxIopsPerGib for this exact
  // (class, engine, storage type). The clamp is monotonic, so this only raises.
  storageGiB = clampStorageToRdsMinimum(storageGiB, eventTrail, {
    storageType,
    minStorageGiB: chosenStorage?.minStorageGiB,
    maxIopsPerGib: chosenStorage?.maxIopsPerGib,
    iops: iopsRequirement,
  });

  let plan;
  try {
    plan = planStorageVolumes({
      storageGiB,
      iops: iopsRequirement,
      throughputMiBps: throughputRequirement,
      primaryMaxGiB: chosenStorage?.maxStorageGiB ?? storageGiB,
      additionalMaxGiB: chosenStorage?.supportedAdditionalVolumeMaxGiB,
      classSupportsMultiVolume:
        chosenStorage?.supportsAdditionalStorageVolumes ?? false,
      engine: 'oracle',
    });
  } catch (err) {
    if (err instanceof StorageCapacityExceededError) {
      eventTrail.push(
        `Storage layout requires ${err.volumesNeeded} volumes but ${targetInstanceType.instanceType} supports at most ${err.maxVolumes} of ${err.perVolumeCapGiB} GiB; suggesting discussion with AWS DB Specialist SA, ending the workflow...`,
      );
      throw new OracleAssessmentError(
        SIZING_ERRORS.STORAGE_EXCEEDS_LIMIT,
        'Storage size exceeds RDS volume capacity for the selected instance class, arrange a discussion with AWS DB Specialist SA',
        'sizing',
      );
    }
    throw err;
  }

  if (plan.totalVolumes > 1) {
    eventTrail.push(
      `Storage layout: ${plan.totalVolumes} volumes of ${plan.perVolumeGiB} GiB each (primary + ${plan.totalVolumes - 1} additional ${storageType.toUpperCase()} volumes)`,
    );
  }

  return {
    ...targetInstanceType,
    recStorageType: storageType,
    recStorageSizeGB: storageGiB,
    recProvisionedIOPS: iopsRequirement,
    recProvisionedThroughputMiBps: throughputRequirement,
    recStorageVolumeCount: plan.totalVolumes,
    recStoragePerVolumeGiB: plan.perVolumeGiB,
  };
}

export {
  calculatevCPURequirements,
  calculateMemoryRequirements,
  calculateStorageSize,
  calculateIOPSRequirements,
  calculateThroughputRequirements,
  sizeRdsInstance,
};
export type { SizeRdsInstanceInput };
