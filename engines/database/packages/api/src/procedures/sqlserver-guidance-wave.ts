/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import type { IInventoryRecord } from '../schema/inventory.js';
import type { IExecutionUserTaskState } from '../schema/execution-tasks.js';
import { type IServerBackupPlan } from '../execution-runtime/native-backup-plan.js';
import { pathSeparator } from '../execution-runtime/native-backup-locations.js';
import { loadServerBackupPlan } from '../execution-runtime/native-backup-plan.js';
import { resolveExecutionRecords } from '../execution-runtime/resolve-record.js';
import { errorMessage } from '../utils/errors.js';
import { parseIpv4Cidr } from '../utils/ipv4-cidr.js';
import {
  restoresToRdsOverPeering,
  restoresOverPeering,
  usesNativeBackup,
} from './sqlserver-execution-settings-rules.js';
import { resolveTargetVersion } from './generate-iac.js';
import { ENGINE_PROFILES, needsSyncStack } from './engine-profiles.js';
import type { MigrationDecisionOutput } from '../assessment-workflows/types.js';
import {
  ACCOUNT_PLACEHOLDER,
  assertCommandAccountId,
  assertCommandRegion,
  AWS_REGION_RE,
  backedUpByMat,
  REGION_PLACEHOLDER,
} from '../schema/execution-settings.js';
import { assertProjectName } from '../execution-runtime/project-scoped-names.js';
import { reachedThroughClientVpn } from './execution-settings-rules.js';
import { loadExecutionSettings } from './inventory-io.js';
import { readWaveRoster } from '../execution-runtime/wave-roster-store.js';
import { userStepApplies } from '../execution-runtime/execution-route.js';
import { SQLSERVER_EXECUTION_ROUTE } from '../execution-runtime/sqlserver-execution-route.js';
import type { IRosterEntity } from '../schema/wave-roster.js';
import {
  loadMatVpc,
  MAT_VPC_PLACEHOLDERS,
  type IMatVpc,
  type IPeeringSide,
} from './target-vpc.js';

/** The kind of database the IaC deploys for a server. */
type TargetPlatform = 'rds' | 'rds-custom' | 'ec2';

interface ITargetDatabase {
  /** What the pages call it. */
  readonly label: string;
  readonly stackSuffix: string;
  readonly stackContents: string;
}

export const TARGET_DATABASES: Record<TargetPlatform, ITargetDatabase> = {
  rds: {
    label: 'RDS',
    stackSuffix: 'rds',
    stackContents:
      "The RDS for SQL Server instance, with native backup and restore turned on. Its endpoint is in the stack's outputs.",
  },
  'rds-custom': {
    label: 'RDS Custom',
    stackSuffix: 'rds-custom',
    stackContents:
      "The RDS Custom for SQL Server instance. Its endpoint is in the stack's outputs.",
  },
  ec2: {
    label: 'the EC2 instance',
    stackSuffix: 'ec2',
    stackContents:
      "The EC2 instance for SQL Server. Its private IP address is in the stack's outputs.",
  },
};

export interface IWaveServer {
  readonly serverName: string;
  readonly backedUpByMat: boolean;
  /** By native backup and restore, whoever runs it. */
  readonly usesNativeBackup: boolean;
  readonly migrationStrategy?: string;
  readonly targetPlatform: TargetPlatform;
  readonly targetMajorVersion: number;
  readonly accountId: string;
  readonly region: string;
  readonly plan: IServerBackupPlan;
  /** The addresses its VPN gives a computer, once MAT has chosen them. */
  readonly vpnClientCidr?: string;
  readonly targetVpcCidr?: string;
  /** For a page with peering commands, of a server whose VPC peers with MAT's. */
  readonly matVpc?: IMatVpc;
}

/** The wave's servers, once the task knows them and MAT could load them. */
export interface IWave {
  readonly servers?: IWaveServer[];
  /** Why MAT could not load them. */
  readonly loadError?: string;
}

/** Which of the wave's servers a page gives commands for. */
interface IServersOnPage {
  /** The page cleans up after the excluded servers too. */
  readonly withExcluded?: boolean;
  /** The page's User Task, for one that stands on the route: it is for only
   * the servers due at it now, as its decisions are. */
  readonly userStep?: string;
  /** The page gives peering commands, which name MAT's account, Region and range. */
  readonly withMatVpc?: boolean;
}

/**
 * The servers a page gives commands for: the wave's, less those moved to
 * another wave, which get them there, and those excluded, which no later step
 * acts on.
 */
export async function loadWave(
  state:
    | Pick<IExecutionUserTaskState, 'migrationId' | 'waveId' | 'entityIds'>
    | undefined,
  onPage: IServersOnPage = {},
): Promise<IWave> {
  if (!state?.entityIds?.length) return {};
  try {
    const roster = await readWaveRoster(state.migrationId, state.waveId);
    const shown = state.entityIds.filter((id) =>
      showsServer(roster?.entities[id], onPage),
    );
    const servers = await loadWaveServers(state.migrationId, shown);
    return {
      servers: onPage.withMatVpc ? await serversWithMatVpc(servers) : servers,
    };
  } catch (error) {
    return { loadError: errorMessage(error) };
  }
}

async function serversWithMatVpc(
  servers: IWaveServer[],
): Promise<IWaveServer[]> {
  if (!servers.some(peersWithMatOnRds)) return servers;
  const matVpc = await loadMatVpc();
  return servers.map((server) =>
    peersWithMatOnRds(server) ? { ...server, matVpc } : server,
  );
}

/** A server not on the roster yet gets its commands. */
function showsServer(
  entity: IRosterEntity | undefined,
  { withExcluded = false, userStep }: IServersOnPage,
): boolean {
  if (!entity) return true;
  if (userStep) {
    return userStepApplies(entity, userStep, SQLSERVER_EXECUTION_ROUTE).applies;
  }
  return !entity.movedOut && (withExcluded || entity.state !== 'excluded');
}

export interface IWavePaths {
  readonly matBacksUp: boolean;
  readonly youBackUp: boolean;
  readonly youMigrateAnotherWay: boolean;
}

const EVERY_PATH: IWavePaths = {
  matBacksUp: true,
  youBackUp: true,
  youMigrateAnotherWay: true,
};

/** Who backs up the wave's servers MAT restores, and whether you migrate others another way. */
export function wavePaths({ servers }: IWave): IWavePaths {
  if (!servers) return EVERY_PATH;
  return {
    matBacksUp: servers.some((server) => server.backedUpByMat),
    youBackUp: servers.some(
      (server) => !server.backedUpByMat && server.usesNativeBackup,
    ),
    youMigrateAnotherWay: servers.some((server) => !server.usesNativeBackup),
  };
}

/** The targets the wave's servers deploy, or RDS before MAT knows them. */
export function wavePlatforms({ servers }: IWave): TargetPlatform[] {
  return servers?.length
    ? [...new Set(servers.map(({ targetPlatform }) => targetPlatform))]
    : ['rds'];
}

export function backsUpToS3({ backupTo }: IServerBackupPlan): boolean {
  return backupTo === 's3';
}

/** Restored from the backups its scheduled upload copies from its disk. */
export function uploadsFromItsDisk({
  usesNativeBackup,
  plan,
}: IWaveServer): boolean {
  return usesNativeBackup && !backsUpToS3(plan);
}

/** Restored from the backups SQL Server writes to S3 itself. */
export function backsUpStraightToS3({
  usesNativeBackup,
  plan,
}: IWaveServer): boolean {
  return usesNativeBackup && backsUpToS3(plan);
}

/** One of the wave's servers passes the test, or may, before MAT knows them. */
export function waveHas(
  { servers }: IWave,
  test: (server: IWaveServer) => boolean,
): boolean {
  return servers === undefined || servers.some(test);
}

export function onWindows({ backupFolder }: IServerBackupPlan): boolean {
  return pathSeparator(backupFolder) === '\\';
}

export function targetDatabase({
  targetPlatform,
}: IWaveServer): ITargetDatabase {
  return TARGET_DATABASES[targetPlatform];
}

/** What a server migrated with DMS has in its `-migration-sync` stack. */
export const SYNC_STACK_CONTENTS =
  'the DMS replication instance, with its endpoints, task and source secret';

/** Its project has a `-migration-sync` stack too. */
export function withSyncStack({ migrationStrategy }: IWaveServer): boolean {
  return needsSyncStack(
    ENGINE_PROFILES.sqlserver.capabilities(
      migrationStrategy as MigrationDecisionOutput,
    ),
  );
}

/** Refuses a server whose names would break the commands MAT renders for it. */
export function assertSafeServer({
  plan,
  accountId,
  region,
  vpnClientCidr,
  targetVpcCidr,
  matVpc,
}: IWaveServer): void {
  assertProjectName(plan.projectName, "a server's commands");
  assertCommandAccountId(accountId);
  assertCommandRegion(region);
  assertCommandRange('the VPN range', vpnClientCidr);
  assertCommandRange('the target VPC range', targetVpcCidr);
  if (matVpc) assertSafeMatVpc(matVpc);
}

function assertSafeMatVpc({ accountId, region, cidr }: IPeeringSide): void {
  if (accountId !== MAT_VPC_PLACEHOLDERS.accountId) {
    assertCommandAccountId(accountId);
  }
  if (region !== MAT_VPC_PLACEHOLDERS.region) assertCommandRegion(region);
  if (cidr !== MAT_VPC_PLACEHOLDERS.cidr)
    assertCommandRange('its own VPC range', cidr);
}

function assertCommandRange(name: string, cidr: string | undefined): void {
  if (cidr !== undefined && (cidr !== cidr.trim() || !parseIpv4Cidr(cidr))) {
    throw new Error(`MAT cannot use ${name} "${cidr}" in a command.`);
  }
}

export function targetStackName(server: IWaveServer): string {
  assertSafeServer(server);
  return `${server.plan.projectName}-${targetDatabase(server).stackSuffix}`;
}

/** MAT on a laptop reaches the database it restores through a VPN into its VPC. */
export function connectsThroughClientVpn({
  migrationStrategy,
}: IWaveServer): boolean {
  return reachedThroughClientVpn({
    sourceEngine: 'sqlserver',
    recMigrationStrategy: migrationStrategy,
  });
}

export function peersWithMat({ migrationStrategy }: IWaveServer): boolean {
  return restoresOverPeering({ recMigrationStrategy: migrationStrategy });
}

/** It peers with MAT on RDS, whose subnets the peering commands route. */
export function peersWithMatOnRds({
  migrationStrategy,
  targetPlatform,
}: IWaveServer): boolean {
  return restoresToRdsOverPeering({
    recMigrationStrategy: migrationStrategy,
    recTargetPlatform: targetPlatform,
  });
}

/** MAT in AWS restores to it over a peering its pages give no commands for, which the reader sets up. */
export function peersWithMatByHand(server: IWaveServer): boolean {
  return peersWithMat(server) && !peersWithMatOnRds(server);
}

export function clientVpnContext(server: IWaveServer): string {
  return connectsThroughClientVpn(server)
    ? ' -c clientVpnCertificateArn=<certificate ARN>'
    : '';
}

function targetPlatformOf({
  recTargetPlatform,
}: IInventoryRecord): TargetPlatform {
  if (recTargetPlatform === 'ec2') return 'ec2';
  return recTargetPlatform === 'rds-custom' || recTargetPlatform === 'rds-byom'
    ? 'rds-custom'
    : 'rds';
}

async function loadWaveServers(
  migrationId: string,
  entityIds: string[],
): Promise<IWaveServer[]> {
  const records = await resolveExecutionRecords(migrationId, entityIds);
  return Promise.all(
    records
      .filter((record) => record.sourceEngine === 'sqlserver')
      .map((record) => loadWaveServer(migrationId, record)),
  );
}

async function loadWaveServer(
  migrationId: string,
  record: IInventoryRecord,
): Promise<IWaveServer> {
  const settings = await loadExecutionSettings(
    migrationId,
    record.dbIdentifier,
  );
  const region = AWS_REGION_RE.test(record.targetAWSRegion)
    ? record.targetAWSRegion
    : REGION_PLACEHOLDER;
  return {
    serverName: record.dbIdentifier,
    backedUpByMat: backedUpByMat(settings) && usesNativeBackup(record),
    usesNativeBackup: usesNativeBackup(record),
    migrationStrategy: record.recMigrationStrategy,
    targetPlatform: targetPlatformOf(record),
    targetMajorVersion: resolveTargetVersion(record),
    accountId: settings?.targetAwsAccountId ?? ACCOUNT_PLACEHOLDER,
    region,
    plan: { ...(await loadServerBackupPlan(migrationId, record)), region },
    ...(settings?.clientVpnCidr
      ? { vpnClientCidr: settings.clientVpnCidr }
      : {}),
    ...(settings?.targetVpcCidr
      ? { targetVpcCidr: settings.targetVpcCidr }
      : {}),
  };
}
