/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
const sqlServerConfig = {
  minimumSupportedVersion: 14,
  // RDS Custom for SQL Server only offers major versions 15 (2019) and 16
  // (2022) — it does NOT support 14 (2017) like regular RDS does. When a
  // workload routed to RDS Custom is assessed below this floor, sizing surfaces
  // a specialist-routed error (see getSqlServerAssessment) rather than silently
  // sizing on a version the customer did not choose; upgrading to 2019+ unblocks
  // automated sizing. See DescribeDBEngineVersions for custom-sqlserver-ee / -se.
  rdsCustomMinimumSupportedVersion: 15,
  // Source features whose on-premises implementation is replaced by an
  // AWS-managed equivalent on RDS, and which the customer therefore cannot
  // configure on the target at any edition. RDS builds Multi-AZ itself —
  // choosing Database Mirroring, Always On AGs or block level replication based
  // on the deployed version and edition — and Multi-AZ is offered on Enterprise,
  // Standard and Web with no additional licensing. A source running Always On
  // consequently says nothing about the edition the target needs, so these
  // features are deliberately excluded from the edition-downgrade decision.
  //
  // Distributed Availability Groups is NOT listed here: that is the mechanism
  // behind RDS read replicas, which are Enterprise-only. It stays an Enterprise
  // driver below, alongside the isReadReplicaRequired check.
  rdsManagedResiliencyFeatures: [
    'Always On Availability Groups',
    'Contained Availability Groups',
    'Automatic read-write connection rerouting',
    'Mirrored backups',
  ],
  enterpriseLevelFeatures: [
    // High Availability
    'Distributed Availability Groups',
    'Online page and file restore',
    'Online index create and rebuild',
    'Resumable online index rebuilds',
    'Resumable online ADD CONSTRAINT',
    'Online schema change',
    'Fast recovery',
    'Hot add memory and CPU',
    // Scalability & Performance
    'Resource Governor',
    'NUMA-aware large page memory and buffer array allocation',
    'I/O Resource Governance',
    'Read-ahead',
    'Advanced scanning',
    'Online nonclustered columnstore index rebuild',
    'In-Memory Database: Memory-optimized TempDB metadata',
    'In-Memory Database: hybrid buffer pool support for direct write',
    'AVX-512 support',
    'Integrated acceleration and offloading (hardware)',
    'Columnstore aggregate pushdown, string predicate pushdown, and SIMD optimizations',
    // Intelligent Query Processing
    'Automatic tuning',
    'Batch mode adaptive joins',
    'Batch mode memory grant feedback',
    'Batch mode on rowstore',
    'Row mode memory grant feedback',
    'Cardinality estimate feedback',
    'Degree of parallelism (DOP) feedback',
    'Memory grant feedback persistence and percentile',
    // Data Warehouse
    'Star join query optimizations',
    'Parallel query processing on partitioned tables and indexes',
    'Global batch aggregation',
    // Replication
    'Peer-to-peer transactional replication',
    'Peer-to-peer transactional replication (last write wins)',
    'Oracle publishing',
    // Manageability
    'Distributed partitioned views',
    'Parallel index maintenance operations',
    'Automatic use of indexed view by query optimizer',
    'Parallel consistency check',
    'SQL Server Utility Control Point',
    // Programmability
    'Advanced R integration',
    'Advanced Python integration',
    'Machine Learning Server (Standalone)',
    'Query Store on secondary replicas',
    // Scale Limits
    'Unlimited compute capacity (OS maximum)',
    'Unlimited buffer pool memory (OS maximum)',
    'Unlimited columnstore segment cache',
    'Unlimited memory-optimized data size per database',
  ],
  rdsUnsupportedFeatures: [
    'Buffer pool extension',
    'Custom password policies',
    'Data Quality Services',
    'Database snapshots',
    'Extended stored procedures, including xp_cmdshell',
    'FILESTREAM',
    'File tables',
    'Machine Learning and R Services',
    'Policy-Based Management',
    'Polybase',
    'Replication',
    'Server-level triggers',
    'Service Broker endpoints',
    'Stretch database',
    'TRUSTWORTHY database property',
    'T-SQL endpoints',
    'WCF Data Services',
    'CLR on SQL 2017 and newer version',
  ],
  unsupportedBIFeatures: [
    'SSAS on SQL 2022',
    'SSAS on Multi-AZ',
    'SSIS project deployment only',
    `Use only D:\\S3 folder for working with files`,
    'Import column and export column transformations and the script component on the Data Flow Task',
    'SSIS Scale out',
    'SSIS with read replica',
    'SSIS packages that perform OS level tasks, execute powershell scripts',
    'SSRS with read replica',
    'SSRS subscriptions through Microsoft Windows File share',
    'SSRS Scale out',
  ],
  // SQL Server major versions Amazon RDS offers BYOM ("Bring your own media")
  // on: 2019 (15), 2022 (16) and 2025 (17). A record recommended onto an older
  // major version (e.g. 2017, which regular RDS still supports) cannot use BYOM
  // and is routed to License Included instead.
  byomSupportedMajorVersions: [15, 16, 17],
  rdsMaxCapacity: {
    vCPU: 192,
    memory: 4096, //4 TB
    storage: 65536, //64 TB
    iops: 256000, // 256K
    throughput: 4000, //4000MB/s
  },
  rdsCustomMaxCapacity: {
    vCPU: 192,
    memory: 4096, //4 TB
    storage: 65536, //64 TB
    iops: 256000, // 256K
    throughput: 4000, //4000MB/s
  },
} as const;

export { sqlServerConfig };
