/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
const rdsOracleConfig = {
  minimumSupportedVersion: 19,
  supportedVersions: ['12cR1', '12cR2', '18c', '19c'] as string[],
  rdsUnsupportedFeatures: [
    'Database Vault',
    'FTP and SFTP',
    'Hybrid partitioned tables',
    'Messaging Gateway',
    'Real Application Clusters (RAC)',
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

export { rdsOracleConfig };
