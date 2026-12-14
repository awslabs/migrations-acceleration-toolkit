/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import type { MigrationDecisionOutput } from '../assessment-workflows/types.js';
import type { SourceEngine } from '../schema/source-engine.js';
import {
  ORACLE_DATA_PUMP_AND_DMS,
  SQLSERVER_NATIVE_BACKUP_RESTORE,
  sqlServerMajorEngineVersion,
} from '../assessment-workflows/types.js';

export type RdsIntegration = 'oracle-s3' | 'sqlserver-backup-restore';

/** The `<project>-source-db-credentials` secret MAT connects to the source with. */
export interface SourceDbSecretProfile {
  /** What the secret is for and how to fill it in, also shown in the README. */
  description: string;
  /** What the customer fills in. MAT recognises an unfilled field by its `_PLACEHOLDER` suffix. */
  placeholders: Record<string, string | number | boolean>;
  /** `secretsmanager.HostedRotation` factory for the login. */
  hostedRotation: string;
}

interface StoragePerformance {
  iops: number;
  throughputMiBps: number;
}

/** What RDS gives a gp3 volume of some size, and what it can be asked for. */
export interface Gp3Performance {
  /** What RDS provisions without being asked. */
  baseline: StoragePerformance;
  /** The most it can be asked for. Absent where it takes no IOPS or throughput at all. */
  max?: StoragePerformance;
  /** The fewest IOPS per GiB it can have, which a large volume's baseline can fall short of. */
  minIopsPerGiB: number;
}

const GP3_BASELINE: StoragePerformance = { iops: 3000, throughputMiBps: 125 };

/** Which optional migration resources a strategy needs. */
interface MigrationCapabilities {
  needsDms: boolean;
  needsGoldenGate: boolean;
  needsStagingEc2: boolean;
  usesSourceDbSecret: boolean;
}

/** The capabilities whose resources go in `<project>-migration-sync`. */
export type SyncStackCapabilities = Pick<
  MigrationCapabilities,
  'needsDms' | 'needsGoldenGate' | 'needsStagingEc2'
>;

/** The migration needs resources created after the database, in `<project>-migration-sync`. */
export function needsSyncStack({
  needsDms,
  needsGoldenGate,
  needsStagingEc2,
}: SyncStackCapabilities): boolean {
  return needsDms || needsGoldenGate || needsStagingEc2;
}

// Per-engine values needed to generate IaC.
interface EngineProfile {
  /** Human-readable name for generated docs/comments, e.g. 'SQL Server'. */
  label: string;
  /** Listener port for the DB security group. */
  dbPort: number;
  /** Fallback values used when the assessment left a field unset. */
  defaults: {
    targetVersion: number;
    migrationStrategy: MigrationDecisionOutput;
  };
  /** How to render the CDK database engine for this source engine. */
  cdk: {
    /** `DatabaseInstanceEngine` expression for a managed RDS instance. */
    engine(edition: string, version: number): string;
    /** RDS Custom `CfnDBInstance.engine` string. */
    customEngine(edition: string): string;
  };
  /** DMS endpoint settings; omitted for engines that don't use DMS here. */
  dms?: {
    engineName: string;
  };
  capabilities(strategy: MigrationDecisionOutput): MigrationCapabilities;
  sourceDbSecret: SourceDbSecretProfile;
  /** What RDS restores the data from. */
  rdsIntegration: RdsIntegration;
  /** docs.aws.amazon.com/AmazonRDS/latest/UserGuide/CHAP_Storage.html#gp3-storage */
  gp3(storageGiB: number): Gp3Performance;
  /**
   * The most storage autoscaling may grow the primary volume to. RDS refuses
   * a threshold above the most the engine and instance class can allocate,
   * which the IaC does not know, so this is a value every current class of
   * the engine allows (USER_PIOPS.Autoscaling.html).
   */
  maxAutoscaledStorageGiB: number;
}

/**
 * The version is built with `of()`: CDK has no `VER_` member for some versions
 * RDS offers, such as SQL Server 17 and Oracle 23.
 */
function databaseInstanceEngine(
  factory: string,
  versionClass: 'OracleEngineVersion' | 'SqlServerEngineVersion',
  version: string,
): string {
  return `rds.DatabaseInstanceEngine.${factory}({ version: rds.${versionClass}.of('${version}', '${version}') })`;
}

export const ENGINE_PROFILES = {
  oracle: {
    label: 'Oracle',
    dbPort: 1521,
    defaults: {
      targetVersion: 19,
      migrationStrategy: 'oracle-data-pump',
    },
    cdk: {
      engine(edition, version) {
        // oracle 21 and newer only works with container database (cdb) engine, so we need the cdb variant
        const isCdb = version >= 21;
        const factory =
          edition === 'standard-edition'
            ? isCdb
              ? 'oracleSe2Cdb'
              : 'oracleSe2'
            : isCdb
              ? 'oracleEeCdb'
              : 'oracleEe';
        return databaseInstanceEngine(
          factory,
          'OracleEngineVersion',
          `${version}`,
        );
      },
      customEngine() {
        return 'custom-oracle-ee';
      },
    },
    dms: {
      engineName: 'oracle',
    },
    capabilities(strategy) {
      return {
        needsDms: strategy === ORACLE_DATA_PUMP_AND_DMS,
        needsGoldenGate: strategy === 'oracle-data-pump-and-golden-gate',
        needsStagingEc2: strategy === 'xtts',
        usesSourceDbSecret: true,
      };
    },
    sourceDbSecret: {
      description:
        'Oracle source login MAT runs the DataPump export with. Populate host/port/connectType/connectValue/username/password before the migration starts. connectType is SID or SERVICE_NAME, and connectValue is the matching identifier.',
      placeholders: {
        host: 'SOURCE_HOST_PLACEHOLDER',
        port: 1521,
        connectType: 'SERVICE_NAME',
        connectValue: 'SOURCE_SERVICE_NAME_PLACEHOLDER',
        username: 'SOURCE_USER_PLACEHOLDER',
      },
      hostedRotation: 'oracleSingleUser',
    },
    rdsIntegration: 'oracle-s3',
    gp3(storageGiB) {
      // From 200 GiB, RDS stripes the storage across four volumes.
      return storageGiB < 200
        ? { baseline: GP3_BASELINE, minIopsPerGiB: 0 }
        : {
            baseline: { iops: 12000, throughputMiBps: 500 },
            max: { iops: 64000, throughputMiBps: 4000 },
            minIopsPerGiB: 0,
          };
    },
    maxAutoscaledStorageGiB: 65536,
  },
  sqlserver: {
    label: 'SQL Server',
    dbPort: 1433,
    defaults: {
      targetVersion: 15,
      migrationStrategy: SQLSERVER_NATIVE_BACKUP_RESTORE,
    },
    cdk: {
      engine(edition, version) {
        // Each recommended edition maps to its own engine. A two-way
        // `standard-edition ? se : ee` sent Web *and* Developer to Enterprise,
        // so a Web recommendation deployed (and was billed as) an Enterprise
        // instance. Developer has no RDS engine in CDK at all — generate-iac
        // refuses it before reaching here rather than substituting one.
        const factory =
          edition === 'standard-edition'
            ? 'sqlServerSe'
            : edition === 'web-edition'
              ? 'sqlServerWeb'
              : 'sqlServerEe';
        return databaseInstanceEngine(
          factory,
          'SqlServerEngineVersion',
          sqlServerMajorEngineVersion(version),
        );
      },
      customEngine(edition) {
        return edition === 'standard-edition'
          ? 'custom-sqlserver-se'
          : 'custom-sqlserver-ee';
      },
    },
    capabilities(strategy) {
      return {
        needsDms: false,
        needsGoldenGate: false,
        needsStagingEc2: false,
        usesSourceDbSecret: strategy === SQLSERVER_NATIVE_BACKUP_RESTORE,
      };
    },
    sourceDbSecret: {
      description:
        "SQL Server source login MAT backs up the databases with. Populate host/port/username/password before Check the servers: it and the full backup fail this server while the placeholders are still in. To take the backups yourself instead, set Hybrid data migration to No in Data Migration Settings. MAT needs a network path to the source. For a named instance, use the instance's TCP port. Set trustServerCertificate to true only if MAT cannot verify the source's certificate: the connection stays encrypted, but can then be intercepted.",
      placeholders: {
        host: 'SOURCE_HOST_PLACEHOLDER',
        port: 1433,
        username: 'SOURCE_USER_PLACEHOLDER',
        trustServerCertificate: false,
      },
      hostedRotation: 'sqlServerSingleUser',
    },
    rdsIntegration: 'sqlserver-backup-restore',
    gp3() {
      return {
        baseline: GP3_BASELINE,
        max: { iops: 80000, throughputMiBps: 2000 },
        minIopsPerGiB: 0.5,
      };
    },
    maxAutoscaledStorageGiB: 16384,
  },
} as const satisfies Record<SourceEngine, EngineProfile>;

export function resolveEngineProfile(sourceEngine: string | undefined): {
  engine: SourceEngine;
  profile: EngineProfile;
} {
  if (sourceEngine && sourceEngine in ENGINE_PROFILES) {
    const engine = sourceEngine as SourceEngine;
    return { engine, profile: ENGINE_PROFILES[engine] };
  }
  throw new Error(
    `Cannot generate IaC: unknown source engine "${sourceEngine ?? '(unset)'}"`,
  );
}

export function getCdkEngine(
  edition: string,
  version: number,
  sourceEngine: SourceEngine,
): string {
  return ENGINE_PROFILES[sourceEngine].cdk.engine(edition, version);
}
