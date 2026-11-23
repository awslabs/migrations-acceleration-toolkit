/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
/**
 * The `featureUsage` entry that says the source database runs Real Application
 * Clusters. It is the single source of truth for "this database uses RAC" — the
 * inventory used to carry a separate `isRacCluster` boolean saying the same
 * thing, and the two could disagree.
 */
const RAC_FEATURE_USAGE = 'Real Application Clusters (RAC)';

/**
 * Whether the source database runs RAC, per its collected feature usage.
 *
 * Takes `unknown` on purpose: the inventory record schema passes unknown keys
 * through, and a record can reach here straight from a stored revision, so
 * `featureUsage` is not guaranteed to be the array its type claims. Anything
 * that is not an array answers "no" rather than throwing — this question is
 * asked while building a report over a whole portfolio, where one malformed
 * record must not take the report with it.
 */
function usesRacFeature(featureUsage: unknown): boolean {
  return (
    Array.isArray(featureUsage) && featureUsage.includes(RAC_FEATURE_USAGE)
  );
}

const rdsOracleConfig = {
  minimumSupportedVersion: 19,
  supportedVersions: ['12cR1', '12cR2', '18c', '19c'] as string[],
  rdsUnsupportedFeatures: [
    'Database Vault',
    'FTP and SFTP',
    'Hybrid partitioned tables',
    'Messaging Gateway',
    RAC_FEATURE_USAGE,
    'Real Application Security',
    'Unified Auditing Pure Mode',
    'Workspace Manager (WMSYS)',
    'Flashback Database',
  ] as string[],
  rdsMaxCapacity: {
    vCPU: 192,
    memory: 4096, //4 TB
    storage: 262144, //256 TB
    iops: 256000, // 256K
    throughput: 16000, //16000MB/s
  },
} as const;

export { RAC_FEATURE_USAGE, rdsOracleConfig, usesRacFeature };
