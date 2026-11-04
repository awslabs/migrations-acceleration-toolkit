/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import {
  DeploymentEnvironmentSchema,
  RdsInstanceSpec,
  RecommendationOverrides,
  SizeRdsInstanceInput,
  SqlServerUtilisationMetrics,
  StorageType,
  isRdsCustomPlatform,
  pricingLicenseTypeFor,
} from '../types';
import {
  MAX_TOTAL_STORAGE_TIB,
  StorageCapacityExceededError,
  clampStorageToRdsMinimum,
  planStorageVolumes,
} from '../storage-volume-planner';
import { SIZING_ERRORS, SqlServerAssessmentError } from './error';
import {
  EngineVersionNotAvailableError,
  filterInstanceTypes,
  getDeveloperEditionInstanceClasses,
  getInstanceSpec,
  getMinStorageByType,
  selectBestInstance,
} from '../rds-client';
import { getInstanceSpecsMapFromPricing } from '../pricing-client';
import { filterDeveloperEditionInstances } from './developer-edition-instances';

// Maximum IOPS and throughput a single RDS for SQL Server gp3 volume can
// deliver. As of the June 2026 gp3 limit increase, each gp3 volume scales to
// 80,000 IOPS and 2,000 MiB/s (up from 16,000 IOPS / 1,000 MiB/s). Above these
// per-volume limits gp3 is no longer sufficient, so io2 is selected instead.
// See: https://aws.amazon.com/about-aws/whats-new/2026/06/rds-sqlserver-increases-gp3-limits/
const GP3_MAX_IOPS_PER_VOLUME = 80_000;
const GP3_MAX_THROUGHPUT_MIBPS_PER_VOLUME = 2_000;

// RDS Custom for SQL Server does NOT get the June 2026 gp3 increase and does not
// support additional storage volumes, so its single gp3 volume is capped at the
// older 16,000 IOPS / 1,000 MiB/s per instance. A Custom workload above these
// limits cannot be served by gp3 and must use io2 (up to 256,000 IOPS). Using
// the higher regular-RDS gp3 ceiling here would select gp3 for a Custom target
// whose IOPS/throughput no orderable Custom gp3 class can provision, leaving
// sizing with zero candidates. These caps are verified against
// DescribeOrderableDBInstanceOptions for the custom-sqlserver-* engines.
const RDS_CUSTOM_GP3_MAX_IOPS_PER_VOLUME = 16_000;
const RDS_CUSTOM_GP3_MAX_THROUGHPUT_MIBPS_PER_VOLUME = 1_000;

// gp3 also caps IOPS at a ratio of its allocated size: at most 500 IOPS per
// GiB. A small volume that needs high IOPS therefore cannot be served by gp3
// even when the absolute IOPS is under GP3_MAX_IOPS_PER_VOLUME, and must use
// io2 instead. The ratio is scale-invariant under the equal split done by
// planStorageVolumes (dividing both IOPS and size by N leaves IOPS/GiB
// unchanged), so it is safe to evaluate against the total requirement here.
const GP3_MAX_IOPS_PER_GIB = 500;

function calculatevCPURequirements(
  utilisationMetrics: SqlServerUtilisationMetrics,
  eventTrail?: string[],
): number {
  eventTrail?.push('Calculating vCPU requirements...');

  if (
    !utilisationMetrics.metrics?.cpu ||
    utilisationMetrics.metrics.cpu.p95 === 0
  ) {
    eventTrail?.push('No CPU metrics available, using 75% of vCPU count...');
    return utilisationMetrics.vCPUCount * 0.75;
  }

  eventTrail?.push('Using CPU metrics to calculate vCPU requirements...');
  return utilisationMetrics.vCPUCount * utilisationMetrics.metrics.cpu.p95;
}

function calculateMemoryRequirements(
  utilisationMetrics: SqlServerUtilisationMetrics,
  eventTrail?: string[],
): number {
  eventTrail?.push('Calculating memory requirements...');

  if (
    !utilisationMetrics.metrics?.memory ||
    utilisationMetrics.metrics.memory.utilisationPercentage === 0
  ) {
    eventTrail?.push('No memory metrics available, using 90% of max memory...');
    return utilisationMetrics.totalMemory * 0.9;
  }

  eventTrail?.push('Using memory metrics to calculate memory requirements...');
  return (
    utilisationMetrics.totalMemory *
    utilisationMetrics.metrics.memory.utilisationPercentage
  );
}

function calculateThrougputRequirements(
  utilisationMetrics: SqlServerUtilisationMetrics,
  eventTrail?: string[],
): number {
  eventTrail?.push('Calculating throughput requirements...');

  if (!utilisationMetrics.metrics?.maxThroughput) {
    eventTrail?.push('No throughput metrics available...');
    return 0;
  }

  eventTrail?.push('Using throughput metrics...');
  return utilisationMetrics.metrics.maxThroughput * 0.9;
}

function calculateIOPSRequirements(
  utilisationMetrics: SqlServerUtilisationMetrics,
  eventTrail?: string[],
): number {
  eventTrail?.push('Calculating IOPS requirements...');

  if (!utilisationMetrics.metrics?.iops) {
    eventTrail?.push('No IOPS metrics available...');
    return 0;
  }

  eventTrail?.push('Using IOPS metrics...');
  return utilisationMetrics.metrics.iops.max * 0.9;
}

function selectStorageType(
  utilisationMetrics: SqlServerUtilisationMetrics,
  storageGiB: number,
  eventTrail: string[],
  isRdsCustom = false,
): StorageType {
  eventTrail.push('Selecting storage type...');

  // RDS Custom for SQL Server has lower per-instance gp3 caps than regular RDS
  // (it didn't get the June 2026 increase), so a workload gp3 could serve on
  // regular RDS may need io2 on RDS Custom.
  const gp3MaxIops = isRdsCustom
    ? RDS_CUSTOM_GP3_MAX_IOPS_PER_VOLUME
    : GP3_MAX_IOPS_PER_VOLUME;
  const gp3MaxThroughput = isRdsCustom
    ? RDS_CUSTOM_GP3_MAX_THROUGHPUT_MIBPS_PER_VOLUME
    : GP3_MAX_THROUGHPUT_MIBPS_PER_VOLUME;

  const iops = calculateIOPSRequirements(utilisationMetrics, eventTrail);
  const throughput = calculateThrougputRequirements(
    utilisationMetrics,
    eventTrail,
  );

  if (iops === 0 && throughput === 0) {
    eventTrail.push('IOPS and throughput are 0, defaulting to gp3 storage...');
    return 'gp3';
  }

  if (iops > 256000 || throughput > 4000) {
    eventTrail.push(
      'IOPS > 256k OR throughput > 4000, storage requirements exceed maximum limits, suggesting discussion with AWS DB Specialist...',
    );
    throw new SqlServerAssessmentError(
      SIZING_ERRORS.STORAGE_REQUIREMENTS_EXCEED_MAXIMUM,
      'Storage requirements exceed maximum limits.',
      'sizing',
    );
  }

  if (iops > gp3MaxIops || throughput > gp3MaxThroughput) {
    eventTrail.push(
      `IOPS > ${gp3MaxIops} OR throughput > ${gp3MaxThroughput} MiB/s (${
        isRdsCustom ? 'RDS Custom ' : ''
      }gp3 per-volume limits), selecting io2 storage...`,
    );
    return 'io2';
  }

  // gp3 IOPS are capped at 500 per GiB of allocated storage. A small volume
  // with high IOPS demand exceeds what gp3 can provision, so it needs io2.
  const gp3MaxIopsForSize = storageGiB * GP3_MAX_IOPS_PER_GIB;
  if (iops > gp3MaxIopsForSize) {
    eventTrail.push(
      `IOPS ${Math.ceil(iops)} exceeds gp3 limit of ${GP3_MAX_IOPS_PER_GIB} IOPS/GiB × ${storageGiB} GiB = ${gp3MaxIopsForSize} IOPS, selecting io2 storage...`,
    );
    return 'io2';
  }

  eventTrail.push(
    `IOPS <= ${gp3MaxIops} (and <= ${GP3_MAX_IOPS_PER_GIB} IOPS/GiB) AND throughput <= ${gp3MaxThroughput} MiB/s, selecting gp3 storage...`,
  );
  return 'gp3';
}

function calculateStorageSize(
  utilisationMetrics: SqlServerUtilisationMetrics,
  eventTrail?: string[],
): number {
  eventTrail?.push('Calculating storage size...');

  if (!utilisationMetrics.metrics?.totalStorage) {
    eventTrail?.push('No storage metrics available, defaulting to 100GB...');
    return 100;
  }

  eventTrail?.push('Using storage metrics...');

  // Returned as measured. The orderable minimum for the chosen storage option is
  // applied later, from the API, once the instance class is known -- see
  // clampStorageToRdsMinimum.
  return utilisationMetrics.metrics.totalStorage;
}

/**
 * Memory-priority fallback selector. Used only when no instance satisfies both
 * the vCPU and memory requirements: the memory requirement has already been
 * enforced by the caller (via filtering), so here we pick the instance whose
 * vCPU is as close as possible to the required vCPU. Under the assumption that
 * AWS vCPUs are more performant than the source on-premise CPUs, a class with
 * fewer vCPUs than the raw requirement can still be sufficient, so we minimise
 * the absolute vCPU distance rather than requiring vCPU >= requirement.
 * Ties on vCPU distance are broken by lower on-demand cost, then lower vCPU.
 */
function selectClosestVcpuInstance(
  instanceTypes: RdsInstanceSpec[],
  vCPURequirement: number,
  eventTrail: string[],
): RdsInstanceSpec {
  if (instanceTypes.length === 0) {
    throw new Error(
      'selectClosestVcpuInstance called with an empty instanceTypes array',
    );
  }

  const sorted = [...instanceTypes].sort((a, b) => {
    const distDiff =
      Math.abs(a.vCPU - vCPURequirement) - Math.abs(b.vCPU - vCPURequirement);
    if (distDiff !== 0) return distDiff;
    const costDiff =
      (a.pricing?.onDemandHourlyUSD ?? 0.0) -
      (b.pricing?.onDemandHourlyUSD ?? 0.0);
    if (costDiff !== 0) return costDiff;
    return a.vCPU - b.vCPU;
  });

  const selected = sorted[0];

  eventTrail.push(
    'Memory-priority selection strategy: closest vCPU to requirement (memory requirement already satisfied), tie-broken by lowest cost then lowest vCPU',
  );
  eventTrail.push(
    `Instance selected by memory-priority fallback is: ${selected.instanceType} with vCPU ${selected.vCPU} (requirement ${vCPURequirement.toFixed(1)}, relaxed) and memory ${selected.memoryGiB} GB`,
  );

  return selected;
}

async function sizeRdsInstance(
  input: SizeRdsInstanceInput,
  eventTrail: string[],
  overrides?: RecommendationOverrides,
): Promise<RdsInstanceSpec> {
  eventTrail.push('Sizing RDS instance...');
  // RDS Custom (License Included or BYOM) has lower gp3 storage limits than
  // regular RDS and supports no additional storage volumes, which changes both
  // the gp3→io2 storage-type crossover and the multi-volume gate below. Keyed
  // off the platform alone: the license model does not affect either limit.
  const isRdsCustom = isRdsCustomPlatform(input.target);
  const vCPURequirement = calculatevCPURequirements(
    input.utilisationMetrics as SqlServerUtilisationMetrics,
    eventTrail,
  );

  if (vCPURequirement > 128) {
    eventTrail.push(
      'vCPU requirement exceeds maximum limit of 128, suggesting discussion with AWS DB Specialist, ending the workflow...',
    );
    throw new SqlServerAssessmentError(
      SIZING_ERRORS.VCPU_EXCEEDS_MAXIMUM,
      'vCPU requirement exceeds maximum limit of 128',
      'sizing',
    );
  }

  const memoryRequirement = calculateMemoryRequirements(
    input.utilisationMetrics as SqlServerUtilisationMetrics,
    eventTrail,
  );

  if (memoryRequirement > 4096) {
    eventTrail.push(
      'Memory requirement exceeds maximum limit of 4096 GB, suggesting discussion with AWS DB Specialist ending the workflow...',
    );
    throw new SqlServerAssessmentError(
      SIZING_ERRORS.MEMORY_EXCEEDS_MAXIMUM,
      'Memory requirement exceeds maximum limit of 4096 GB',
      'sizing',
    );
  }

  const iopsRequirement =
    overrides?.storageIOPS ??
    calculateIOPSRequirements(
      input.utilisationMetrics as SqlServerUtilisationMetrics,
      eventTrail,
    );
  if (overrides?.storageIOPS !== undefined) {
    eventTrail.push(`Using overridden provisioned IOPS: ${iopsRequirement}`);
  }

  if (iopsRequirement > 256000) {
    eventTrail.push(
      'IOPS requirement exceeds maximum limit of 256000, suggesting discussion with AWS DB Specialist ending the workflow...',
    );

    throw new SqlServerAssessmentError(
      SIZING_ERRORS.IOPS_EXCEEDS_MAXIMUM,
      'IOPS requirement exceeds maximum limit of 256000',
      'sizing',
    );
  }

  const throughputRequirement =
    overrides?.storageThroughputMiBps ??
    calculateThrougputRequirements(
      input.utilisationMetrics as SqlServerUtilisationMetrics,
      eventTrail,
    );
  if (overrides?.storageThroughputMiBps !== undefined) {
    eventTrail.push(
      `Using overridden provisioned throughput: ${throughputRequirement} MiB/s`,
    );
  }

  if (throughputRequirement > 4000) {
    eventTrail.push(
      'Throughput requirement exceeds maximum limit of 4000 MiB/s, suggesting discussion with AWS DB Specialist ending the workflow...',
    );

    throw new SqlServerAssessmentError(
      SIZING_ERRORS.THROUGHPUT_EXCEEDS_MAXIMUM,
      'Throughput requirement exceeds maximum limit of 4000 MiB/s',
      'sizing',
    );
  }

  const requestedStorageGB =
    overrides?.storageSizeGB ??
    calculateStorageSize(
      input.utilisationMetrics as SqlServerUtilisationMetrics,
      eventTrail,
    );
  if (overrides?.storageSizeGB !== undefined) {
    eventTrail.push(`Using overridden storage size: ${requestedStorageGB} GiB`);
  }

  // selectStorageType() weighs gp3's IOPS-per-GiB ceiling against the allocated
  // size, so it must see a size that is actually orderable -- otherwise a
  // sub-minimum manual override understates the ceiling and pushes the
  // recommendation to io2 when gp3 would serve. No instance class is chosen yet,
  // so take the minimum across all classes for this engine; the orderable cache
  // is keyed without instance class, so this reuses the same fetch that
  // filterInstanceTypes performs moments later.
  const engineMinByType = await getMinStorageByType({
    region: input.region,
    engine: input.engine,
    engineVersion: input.version,
    licenseType: pricingLicenseTypeFor(input.licenseModel),
  });

  // Skipped when storageType is overridden: selectStorageType() is then never
  // consulted, so the pre-clamp has no purpose and its note would name a storage
  // type that was never a candidate.
  let storageGB =
    overrides?.storageType !== undefined
      ? requestedStorageGB
      : clampStorageToRdsMinimum(requestedStorageGB, eventTrail, {
          storageType: 'gp3',
          minStorageGiB: engineMinByType.gp3,
        });

  const storageType =
    overrides?.storageType ??
    selectStorageType(
      input.utilisationMetrics as SqlServerUtilisationMetrics,
      storageGB,
      eventTrail,
      isRdsCustom,
    );
  if (overrides?.storageType !== undefined) {
    eventTrail.push(`Using overridden storage type: ${storageType}`);
  }

  if (storageGB / 1024 > MAX_TOTAL_STORAGE_TIB) {
    eventTrail.push(
      `Storage requirement (${(storageGB / 1024).toFixed(1)} TiB) exceeds RDS maximum limit of ${MAX_TOTAL_STORAGE_TIB} TiB, suggesting discussion with AWS DB Specialist SA ending the workflow...`,
    );

    throw new SqlServerAssessmentError(
      SIZING_ERRORS.STORAGE_EXCEEDS_MAXIMUM,
      `Storage requirement exceeds RDS maximum limit of ${MAX_TOTAL_STORAGE_TIB} TiB, arrange a discussion with AWS DB Specialist SA`,
      'sizing',
    );
  }

  // Developer Edition: resolve the supported class list and which pricing
  // edition to cost it from before building the filter criteria, since pricing
  // keys off that edition. 2019/2022 come from the RDS Custom fleet's orderable
  // options; 2025+ from the classes AWS publishes a Developer price for.
  const majorVersion = Math.trunc(Number(input.version));
  const developerVariant = input.developerVariant ?? 'se';
  const developerClasses =
    input.sourceEdition === 'developer-edition'
      ? await getDeveloperEditionInstanceClasses(
          input.region,
          majorVersion,
          developerVariant,
        )
      : undefined;

  const filterCriteria = {
    engine: input.engine,
    engineVersion: input.version,
    developerPricingEdition: developerClasses?.pricingEdition,
    // The license model drives the pricing SKU: License Included prices against
    // the license-included rows, BYOM against the "Bring your own media" rows.
    // For custom engines it also selects the Custom SKU media type during
    // pricing (li → AWS-provided, byom → Customer-provided).
    licenseType: pricingLicenseTypeFor(input.licenseModel),
    minIOPS: iopsRequirement,
    minMemoryGiB: memoryRequirement,
    minStorageGiB: storageGB,
    minThroughput: throughputRequirement,
    minvCPU: vCPURequirement,
    region: input.region,
    storageType,
    deploymentOption: input.deploymentOption,
    environment: input.environment,
    sourceEdition: input.sourceEdition,
  };

  // Instance class: honor a manual override by looking up that exact class,
  // otherwise filter + rank candidates as usual.
  let targetInstanceType: RdsInstanceSpec;
  if (overrides?.instanceType !== undefined) {
    eventTrail.push(
      `Using overridden instance type: ${overrides.instanceType}, re-deriving its specs and pricing...`,
    );
    const spec = await getInstanceSpec(overrides.instanceType, filterCriteria);
    if (!spec) {
      eventTrail.push(
        `Overridden instance type ${overrides.instanceType} is not orderable for this engine/version/region, ending the workflow...`,
      );
      throw new SqlServerAssessmentError(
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
      `Filtering instance types based on the following criteria: vCPU: ${vCPURequirement}, Memory: ${memoryRequirement} GB, Storage: ${storageGB} GB, Throughput: ${throughputRequirement} MB/s, IOPS: ${iopsRequirement}, Storage Type: ${storageType}`,
    );

    const instanceTypes = await filterInstanceTypes(filterCriteria);

    // Developer Edition supports a smaller class set than Standard/Enterprise,
    // so restrict candidates to the resolved list before ranking.
    let restrictToDeveloperEdition = (
      candidates: RdsInstanceSpec[],
    ): RdsInstanceSpec[] => candidates;
    if (input.sourceEdition === 'developer-edition') {
      eventTrail.push(
        `Recommended edition is Developer Edition (${developerVariant.toUpperCase()}), which supports a smaller set of instance classes than Standard or Enterprise. Restricting instance candidates accordingly...`,
      );
      // Log the class-source decision once per sizing pass, not again on the
      // memory-priority retry below.
      let decisionLogged = false;
      restrictToDeveloperEdition = (candidates) => {
        const filtered = filterDeveloperEditionInstances(
          candidates,
          developerClasses,
          majorVersion,
          developerVariant,
          eventTrail,
          !decisionLogged,
        );
        decisionLogged = true;
        return filtered;
      };
    }

    const eligibleInstanceTypes = restrictToDeveloperEdition(instanceTypes);

    if (eligibleInstanceTypes.length > 0) {
      // Primary path: at least one instance satisfies BOTH the vCPU and memory
      // requirements. Select the best based on the optimiseForLicense strategy.
      const optimiseForLicense = input.optimiseForLicense ?? false;
      // The lever biases selection towards fewer vCPUs because SQL Server is
      // licensed per vCPU — but under BYOM the SQL Server licence is the
      // customer's own, and the only per-vCPU licence charge left in the AWS
      // bill is Windows (about a quarter of the License Included rate). The
      // lever still helps; it just saves far less than its name suggests, and
      // a reviewer comparing two records needs to know which case they are
      // looking at.
      if (optimiseForLicense && input.licenseModel === 'byom') {
        eventTrail.push(
          'Note: "optimise for license" reduces per-vCPU license cost, but under BYOM the SQL Server license is customer-provided — only the Windows license fee scales with vCPU, so the saving is much smaller than under License Included.',
        );
      }
      targetInstanceType = selectBestInstance(
        eligibleInstanceTypes,
        optimiseForLicense,
        eventTrail,
      );
    } else {
      // Fallback path: no single instance satisfies BOTH the vCPU and memory
      // requirements (e.g. a very high vCPU + very high RAM workload where the
      // classes with enough vCPU lack the RAM and vice versa). Rather than
      // ending the workflow with no recommendation, prioritise matching the
      // MEMORY requirement: AWS vCPUs are assumed to be more performant (higher
      // clock speed) than the customer's possibly-older on-premise CPUs, so a
      // class with fewer vCPUs can still be sufficient as long as it covers the
      // memory requirement. We relax the vCPU floor and pick the class whose
      // vCPU is as close as possible to the requirement.
      eventTrail.push(
        `No instance satisfies both the vCPU (${vCPURequirement.toFixed(1)}) and memory (${memoryRequirement.toFixed(1)} GB) requirements.`,
      );
      eventTrail.push(
        'Falling back to memory-priority sizing: matching the memory requirement first and relaxing the vCPU requirement, on the assumption that AWS vCPUs are more performant (higher clock speed) than the source on-premise CPUs...',
      );

      // Re-filter enforcing the memory (and storage/IOPS/throughput)
      // requirement but relaxing the vCPU floor.
      const memoryOnlyCandidates = await filterInstanceTypes({
        ...filterCriteria,
        minvCPU: 0,
      });

      const eligibleMemoryOnly =
        restrictToDeveloperEdition(memoryOnlyCandidates);

      if (eligibleMemoryOnly.length === 0) {
        eventTrail.push(
          'No instance satisfies the memory requirement either, ending the workflow...',
        );
        throw new SqlServerAssessmentError(
          SIZING_ERRORS.NO_INSTANCE_FOUND,
          'Unable to size RDS instance',
          'sizing',
        );
      }

      targetInstanceType = selectClosestVcpuInstance(
        eligibleMemoryOnly,
        vCPURequirement,
        eventTrail,
      );
    }
  }

  const chosenStorage = targetInstanceType.storageOptions.find(
    (s) => s.storageType === storageType,
  );

  // The instance class is now known, so DescribeOrderableDBInstanceOptions can
  // supply the authoritative MinStorageSize and MaxIopsPerGib for this exact
  // (class, engine, storage type). Those supersede the static fallbacks. The
  // clamp is monotonic, so this can only raise the value.
  // The instance class is now known, so its orderable options carry the
  // authoritative MinStorageSize and MaxIopsPerGib for this exact
  // (class, engine, storage type). The clamp is monotonic, so this only raises.
  storageGB = clampStorageToRdsMinimum(storageGB, eventTrail, {
    storageType,
    minStorageGiB: chosenStorage?.minStorageGiB,
    maxIopsPerGib: chosenStorage?.maxIopsPerGib,
    iops: iopsRequirement,
  });
  // `isRdsCustom` (declared above) also gates multi-volume: RDS Custom for SQL
  // Server does not support additional storage volumes regardless of license
  // model.
  let plan;
  try {
    plan = planStorageVolumes({
      storageGiB: storageGB,
      iops: iopsRequirement,
      throughputMiBps: throughputRequirement,
      primaryMaxGiB: chosenStorage?.maxStorageGiB ?? storageGB,
      additionalMaxGiB: chosenStorage?.supportedAdditionalVolumeMaxGiB,
      classSupportsMultiVolume:
        !isRdsCustom &&
        (chosenStorage?.supportsAdditionalStorageVolumes ?? false),
      engine: 'sqlserver',
    });
  } catch (err) {
    if (err instanceof StorageCapacityExceededError) {
      eventTrail.push(
        `Storage layout requires ${err.volumesNeeded} volumes but ${targetInstanceType.instanceType} supports at most ${err.maxVolumes} of ${err.perVolumeCapGiB} GiB; suggesting discussion with AWS DB Specialist SA, ending the workflow...`,
      );
      throw new SqlServerAssessmentError(
        SIZING_ERRORS.STORAGE_EXCEEDS_MAXIMUM,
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
    recStorageSizeGB: storageGB,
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
  calculateThrougputRequirements,
  selectStorageType,
  selectClosestVcpuInstance,
  sizeRdsInstance,
};
