/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { StorageType } from './types';

export interface AdditionalStorageVolume {
  volumeName: string;
  storageType: StorageType;
  allocatedGiB: number;
  iops?: number;
  storageThroughput?: number;
}

// CloudFormation allows up to 3 additional volumes per RDS instance for
// Oracle and SQL Server, for 4 total. Both engines use the volume names
// rdsdbdata2/rdsdbdata3/rdsdbdata4; on SQL Server, RDS automatically mounts
// them as H:/I:/J: on the Windows OS. The per-volume size cap is also
// enforced by CloudFormation (max 65,536 GiB per volume); the actual
// per-volume max for a chosen instance class is read from the RDS
// DescribeOrderableDBInstanceOptions API.
export const MAX_TOTAL_VOLUMES = 4;
export const MAX_VOLUME_TIB = 64;
export const MAX_TOTAL_STORAGE_TIB = MAX_TOTAL_VOLUMES * MAX_VOLUME_TIB;

export type RdsEngineFamily = 'oracle' | 'sqlserver';

/**
 * The orderable limits for one storage option, as reported by
 * rds:DescribeOrderableDBInstanceOptions. There are deliberately no hardcoded
 * defaults for these: like maxStorageGiB and maxIops, they are read from the API
 * per (engine, engine version, instance class, storage type, region). A
 * transcribed table would drift, and it would silently paper over a failed or
 * incomplete API response.
 */
export interface StorageLimits {
  storageType: StorageType;
  /** MinStorageSize -- minimum allocated storage for this option. */
  minStorageGiB?: number;
  /** MaxIopsPerGib -- IOPS:GiB ceiling; storage must be >= iops / this. */
  maxIopsPerGib?: number;
  /** Provisioned IOPS the recommendation will ask for. */
  iops?: number;
}

/**
 * Clamp a recommended/overridden total storage size up to the smallest size that
 * is orderable for the chosen storage option. Every floor is sourced from
 * rds:DescribeOrderableDBInstanceOptions; nothing is assumed.
 *
 * Two floors apply and the greater wins:
 *
 * - `minStorageGiB` (MinStorageSize): the minimum allocated storage for this
 *   (class, engine, storage type). Verified in ap-southeast-2 as Oracle gp2 10,
 *   gp3 20, io1/io2 100; SQL Server 20 for all four types.
 * - `ceil(iops / maxIopsPerGib)` (MaxIopsPerGib): a volume at the flat minimum
 *   cannot necessarily carry the requested IOPS. At 18,000 IOPS an io1 volume
 *   needs 360 GiB even though its flat minimum is 20.
 *
 * Called without `storage` -- before candidate filtering, when no instance class
 * and therefore no orderable options exist -- this is a no-op: no limit is
 * guessed, and the size passes through unchanged.
 *
 * Pushes an event-trail note naming whichever floor is binding. Returns the
 * effective storage size in GiB.
 */
export function clampStorageToRdsMinimum(
  storageGiB: number,
  eventTrail?: string[],
  storage?: StorageLimits,
): number {
  const floors: Array<{ gib: number; label: string }> = [];

  if (storage?.minStorageGiB) {
    floors.push({
      gib: storage.minStorageGiB,
      label: `the RDS ${storage.storageType} minimum of ${storage.minStorageGiB} GiB`,
    });
  }

  if (storage?.iops && storage.iops > 0 && storage.maxIopsPerGib) {
    const iops = Math.ceil(storage.iops);
    const ratioGiB = Math.ceil(iops / storage.maxIopsPerGib);
    floors.push({
      gib: ratioGiB,
      label: `the ${ratioGiB} GiB required to sustain ${iops} IOPS at ${storage.storageType}'s ${storage.maxIopsPerGib} IOPS/GiB ceiling`,
    });
  }

  if (floors.length === 0) {
    return storageGiB;
  }

  const binding = floors.reduce((a, b) => (b.gib > a.gib ? b : a));
  if (storageGiB >= binding.gib) {
    return storageGiB;
  }
  eventTrail?.push(
    `Storage size ${storageGiB} GiB is below ${binding.label}; raising to ${binding.gib} GiB`,
  );
  return binding.gib;
}

export interface VolumePlanInput {
  storageGiB: number;
  iops: number;
  throughputMiBps: number;
  primaryMaxGiB: number;
  additionalMaxGiB?: number;
  classSupportsMultiVolume: boolean;
  engine: RdsEngineFamily;
}

const ADDITIONAL_VOLUME_NAMES: readonly string[] = [
  'rdsdbdata2',
  'rdsdbdata3',
  'rdsdbdata4',
];

export interface VolumePlan {
  totalVolumes: number;
  perVolumeGiB: number;
  perVolumeIops?: number;
  perVolumeThroughputMiBps?: number;
}

export class StorageCapacityExceededError extends Error {
  constructor(
    public volumesNeeded: number,
    public maxVolumes: number,
    public perVolumeCapGiB: number,
  ) {
    super(
      `Storage requires ${volumesNeeded} volumes (max ${maxVolumes} of ${perVolumeCapGiB} GiB each)`,
    );
    this.name = 'StorageCapacityExceededError';
  }
}

/**
 * Plan the storage layout for an RDS recommendation.
 *
 * Splits storage, IOPS and throughput equally across N volumes (primary +
 * additional), where N is the smallest count that lets every volume fit
 * under its per-volume cap. N == 1 yields a single-volume layout.
 */
export function planStorageVolumes(input: VolumePlanInput): VolumePlan {
  const {
    storageGiB,
    iops,
    throughputMiBps,
    primaryMaxGiB,
    additionalMaxGiB,
    classSupportsMultiVolume,
  } = input;

  const additionalCap =
    classSupportsMultiVolume && additionalMaxGiB ? additionalMaxGiB : 0;
  const perVolumeCap = additionalCap
    ? Math.min(primaryMaxGiB, additionalCap)
    : primaryMaxGiB;
  const maxVolumes = additionalCap ? MAX_TOTAL_VOLUMES : 1;

  const volumesNeeded = Math.max(1, Math.ceil(storageGiB / perVolumeCap));

  if (volumesNeeded > maxVolumes) {
    throw new StorageCapacityExceededError(
      volumesNeeded,
      maxVolumes,
      perVolumeCap,
    );
  }

  // No engine floor here: the total has already been clamped to the API's
  // MinStorageSize for the chosen option, so dividing it across volumes cannot
  // land under the minimum. Flooring again here is what previously made the
  // per-volume plan disagree with the priced total.
  const perVolumeGiB = Math.ceil(storageGiB / volumesNeeded);
  const perVolumeIops = iops > 0 ? Math.ceil(iops / volumesNeeded) : undefined;
  const perVolumeThroughputMiBps =
    throughputMiBps > 0
      ? Math.ceil(throughputMiBps / volumesNeeded)
      : undefined;

  return {
    totalVolumes: volumesNeeded,
    perVolumeGiB,
    perVolumeIops,
    perVolumeThroughputMiBps,
  };
}

/**
 * Reconstruct the additional-volume array from a recorded multi-volume
 * recommendation. Returns an empty array for single-volume layouts.
 */
export function buildAdditionalVolumes(input: {
  totalVolumes: number;
  perVolumeGiB: number;
  storageType: StorageType;
  perVolumeIops?: number;
  perVolumeThroughputMiBps?: number;
}): AdditionalStorageVolume[] {
  if (input.storageType !== 'gp3' && input.storageType !== 'io2') {
    throw new Error(
      `Unsupported storage type for RDS additional volumes: ${input.storageType}`,
    );
  }
  if (input.totalVolumes > MAX_TOTAL_VOLUMES) {
    throw new Error(
      `totalVolumes ${input.totalVolumes} exceeds the maximum of ${MAX_TOTAL_VOLUMES}`,
    );
  }
  return Array.from(
    { length: Math.max(0, input.totalVolumes - 1) },
    (_, i) => ({
      volumeName: ADDITIONAL_VOLUME_NAMES[i],
      storageType: input.storageType,
      allocatedGiB: input.perVolumeGiB,
      iops: input.perVolumeIops,
      storageThroughput: input.perVolumeThroughputMiBps,
    }),
  );
}
