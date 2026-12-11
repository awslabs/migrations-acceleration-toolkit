/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import {
  buildDropBackupUserSql,
  buildRemoveBackupLoginSql,
  buildRemoveBackupSetupSql,
} from '../execution-runtime/backup-setup-tsql-templates.js';
import {
  assertSafePlan,
  pathSeparator,
} from '../execution-runtime/native-backup-locations.js';
import {
  databaseBackupsUri,
  FULL_BACKUP_FOLDER,
  LOG_BACKUP_FOLDER,
} from '../execution-runtime/native-backup-layout.js';
import { landingBucketKeyAlias } from '../execution-runtime/landing-bucket.js';
import { escapeMarkdown } from '../utils/markdown.js';
import { isPeering } from './execution-settings-rules.js';
import {
  assertSafeServer,
  backsUpStraightToS3,
  backsUpToS3,
  onWindows,
  TARGET_DATABASES,
  uploadsFromItsDisk,
  waveHas,
  wavePaths,
  wavePlatforms,
  withCustomerDms,
  withSyncStack,
  type IWave,
  type IWaveServer,
} from './sqlserver-guidance-wave.js';
import {
  commandLines,
  databaseList,
  inlineCode,
  localFolders,
  numbered,
  oneOrSeveral,
  type ICommandBlock,
} from './sqlserver-guidance-sections.js';
import { uploadRemovalStep } from './sqlserver-upload-guidance.js';
import { peeringRemovalSteps } from './sqlserver-peering-guidance.js';
import {
  ADD_REQUIRED_CONTEXT,
  migrationStackNames,
  migrationStacksDeletionCommands,
} from './migration-stacks.js';
import {
  cdcTaskDeletionNote,
  CUSTOMER_DMS_SYNC_STACK_CONTENTS,
} from './customer-dms.js';

const RDS_USER_REMOVAL_STEP = "Remove MAT's user from the databases on RDS";

export function cleanUpSection(server: IWaveServer): string {
  const { serverName, plan, backedUpByMat, usesNativeBackup } = server;
  const name = escapeMarkdown(serverName);
  if (!usesNativeBackup) {
    return [
      `### ${name} · you migrated it another way`,
      '',
      `MAT left nothing on ${name}.`,
      '',
      ...commandLines(plan, migrationStackRemovalStep(server)),
    ].join('\n');
  }
  const toS3 = backsUpToS3(plan);
  const hasDatabases = plan.databaseNames.length > 0;
  const credential = toS3
    ? ', and the credential SQL Server wrote to S3 with'
    : '';
  const loginAndUsers = toS3
    ? "MAT's login, its users and the credential SQL Server wrote to S3 with"
    : "MAT's login and its users";
  return [
    `### ${name} · ${backedUpByMat ? 'MAT migrated it' : 'you backed it up, MAT restored it'}`,
    '',
    ...commandLines(
      plan,
      numbered([
        backedUpByMat
          ? [
              {
                intro: `**Remove MAT's login from ${name}.** Run this as a sysadmin login, as you ran the setup script. It drops ${loginAndUsers}. It also drops MAT's log backup job if a step that ended early left it behind:`,
                language: 'sql',
                build: buildRemoveBackupLoginSql,
              },
            ]
          : [
              {
                intro: `**Remove the backup setup from ${name}.** Run this as a sysadmin login, as you ran the setup script. It drops the log backup job if it is still there${credential}:`,
                language: 'sql',
                build: buildRemoveBackupSetupSql,
              },
            ],
        ...(toS3 ? [] : [uploadRemovalStep(server)]),
        ...(backedUpByMat && hasDatabases
          ? [
              [
                {
                  intro: `**${RDS_USER_REMOVAL_STEP}**, which the backups brought across. Run this on RDS:`,
                  language: 'sql',
                  build: buildDropBackupUserSql,
                },
              ],
            ]
          : []),
        ...peeringRemovalSteps(server),
        ...(hasDatabases ? [backupsToKeepStep(server)] : []),
        migrationStackRemovalStep(server),
      ]),
    ),
    ...(hasDatabases
      ? [
          `${oneOrSeveral(
            plan.databaseNames,
            `The setup script switched ${databaseList(plan)} to the FULL recovery model if it was in SIMPLE. If ${name} stays in use, keep backing up its log or switch it back to SIMPLE`,
            `The setup script switched any of ${databaseList(plan)} that were in the SIMPLE recovery model to FULL. If ${name} stays in use, keep backing up their logs or switch them back to SIMPLE`,
          )}: in FULL, a log grows until it is backed up, and can fill the disk.`,
          '',
        ]
      : []),
  ].join('\n');
}

export function backupsToKeepStep(server: IWaveServer): ICommandBlock[] {
  assertSafeServer(server);
  assertSafePlan(server.plan);
  const { serverName, plan, region } = server;
  const databases = databaseList(plan);
  const logChains = oneOrSeveral(
    plan.databaseNames,
    'its log chain',
    'their log chains',
  );
  const fullBackup = oneOrSeveral(
    plan.databaseNames,
    `If ${databases} stays in use on ${escapeMarkdown(serverName)}, take a full backup of it`,
    `Take a full backup of each of ${databases} that stays in use on ${escapeMarkdown(serverName)}`,
  );
  return [
    {
      intro: `**Copy out the backups you keep, before deleting the migration's ${migrationStacksNoun(server)}.** **${migrationStackStepTitle(server)}** deletes the \`${plan.bucketName}\` bucket and every backup in it: the migration's full backups of ${databases}, and all its log backups of them, which were ${logChains} during the migration, with the earlier versions S3 kept of any overwritten or deleted. The commands copy each file's current version. If your backup policy keeps backups for a set time, or for point-in-time restores, copy them out first. A log backup restores only on top of a full backup, so the commands copy each database's full backups and log backups together. They need credentials for the target account that are allowed \`s3:ListBucket\` and \`s3:GetObject\` on the bucket, and \`kms:Decrypt\` on its KMS key. This prints the key's ARN, for the policy, and needs \`kms:DescribeKey\` on it:`,
      language: 'bash',
      build: () =>
        `aws kms describe-key --region ${region} --key-id ${landingBucketKeyAlias(plan.projectName)} --query KeyMetadata.Arn --output text`,
    },
    {
      intro: `If \`<destination>\` is another bucket, they also need \`s3:GetObjectTagging\` on this one, as version 2 of the AWS CLI copies each file's tags, and \`s3:PutObject\` and \`s3:PutObjectTagging\` on the other, with \`kms:GenerateDataKey\` and \`kms:Decrypt\` on its KMS key if it has one: S3 encrypts each file with it, and decrypts again to join the parts of a large one. Replace \`<destination>\` with where you keep the backups, such as another bucket or a folder, and run:`,
      language: 'bash',
      placeholders: ['<destination>'],
      build: () =>
        plan.databaseNames
          .map(
            (databaseName) =>
              `aws s3 cp --recursive "${databaseBackupsUri(plan.bucketName, databaseName)}" "<destination>/${databaseName}/" --region ${region}`,
          )
          .join('\n'),
    },
    {
      intro: `${fullBackup}, the way you take your own backups. The migration's log backups were ${logChains}, so a later log backup of yours restores only on top of them. A restore from a new full backup needs none of them.`,
    },
    ...(uploadsFromItsDisk(server) ? localCopiesBlocks(server) : []),
  ];
}

function localCopiesBlocks({ serverName, plan }: IWaveServer): ICommandBlock[] {
  assertSafePlan(plan);
  const separator = pathSeparator(plan.backupFolder);
  const windows = onWindows(plan);
  const fullFolders = localFolders(plan, FULL_BACKUP_FOLDER);
  const logFolders = localFolders(plan, LOG_BACKUP_FOLDER);
  const removals = fullFolders.flatMap((full, index) => {
    const logs = logFolders[index];
    const database = full.slice(0, full.lastIndexOf(separator));
    return windows
      ? [
          `rmdir /s /q "${full}"`,
          `rmdir /s /q "${logs}"`,
          `rmdir "${database}"`,
        ]
      : [`sudo rm -r "${full}" "${logs}"`, `sudo rmdir "${database}"`];
  });
  return [
    {
      intro: `The migration's backups stay on ${escapeMarkdown(serverName)}: the full backups in ${inlineCode(fullFolders)}, and every log backup the migration took in ${inlineCode(logFolders)}. MAT never deletes them: keep or remove them as your backup policy says. Once your policy no longer needs them, this deletes only those folders, then each database's folder if nothing else is in it, ${windows ? 'in a Command Prompt run as administrator' : 'as a user that can use sudo'}:`,
      language: windows ? 'bat' : 'bash',
      build: () => removals.join('\n'),
    },
  ];
}

/** Last: the steps before it may reach RDS through the VPN it deletes. */
function migrationStackRemovalStep(server: IWaveServer): ICommandBlock[] {
  assertSafeServer(server);
  const { plan, region } = server;
  const vpn = server.connection === 'client-vpn';
  const stacks = { withSyncStack: withSyncStack(server) };
  const stackNames = migrationStackNames(plan.projectName, stacks);
  const noun = migrationStacksNoun(server);
  return [
    {
      intro: `**${migrationStackStepTitle(server)}**, ${stackNames.map((name) => `\`${name}\``).join(' then ')}, with credentials for the target account.${withCustomerDms(server) ? ` ${cdcTaskDeletionNote(plan.projectName)}` : ''} Deleting the ${noun} removes ${removedWithMigrationStack(server)}.${vpn && server.backedUpByMat ? ` Delete the ${noun} only after **${RDS_USER_REMOVAL_STEP}**, which goes through that VPN.` : ''} The database and its admin secret stay:`,
      language: 'bash',
      build: () =>
        migrationStacksDeletionCommands(plan.projectName, region, stacks),
    },
    ...(vpn
      ? [{ intro: 'Then delete its profile in the AWS VPN Client.' }]
      : []),
  ];
}

function migrationStacksNoun(server: IWaveServer): string {
  const stackNames = migrationStackNames(server.plan.projectName, {
    withSyncStack: withSyncStack(server),
  });
  return oneOrSeveral(stackNames, 'stack', 'stacks');
}

function migrationStackStepTitle(server: IWaveServer): string {
  return `Delete the migration's ${migrationStacksNoun(server)} in AWS`;
}

function removedWithMigrationStack(server: IWaveServer): string {
  const { plan, usesNativeBackup, backedUpByMat } = server;
  const parts = [
    "MAT's role",
    ...(usesNativeBackup
      ? [
          'the landing bucket with the backups in it and its KMS key',
          backsUpToS3(plan)
            ? 'the user and access key SQL Server wrote to S3 with'
            : 'the role the backups were uploaded with',
        ]
      : ['the landing bucket and its KMS key']),
    ...(backedUpByMat ? ["the secret for MAT's source login"] : []),
    ...(server.connection === 'client-vpn' ? ['the VPN into its VPC'] : []),
    ...(withCustomerDms(server) ? [CUSTOMER_DMS_SYNC_STACK_CONTENTS] : []),
  ];
  return joinWithAnd(parts);
}

function joinWithAnd(parts: string[]): string {
  if (parts.length < 2) return parts.join('');
  return `${parts.slice(0, -1).join(', ')}${parts.length > 2 ? ',' : ''} and ${parts[parts.length - 1]}`;
}

/** What MAT leaves until Clean up, of what the wave's servers have; all of it before MAT knows them. */
export function leftUntilCleanUp(wave: IWave): string {
  const has = (test: (server: IWaveServer) => boolean) => waveHas(wave, test);
  const restored = has(({ usesNativeBackup }) => usesNativeBackup);
  const toDisk = has(uploadsFromItsDisk);
  const toS3 = has(backsUpStraightToS3);
  const vpn = has(({ connection }) => connection === 'client-vpn');
  const peering = has(({ connection }) => isPeering(connection));
  const dms = has(withCustomerDms);
  const networkPath = [
    ...(vpn ? ['VPN'] : []),
    ...(peering ? ['peering'] : []),
  ];
  const costs = [
    ...(vpn ? ['each VPN costs from about $0.10 an hour'] : []),
    ...(dms ? ['each DMS replication instance costs by the hour'] : []),
    ...(restored ? ['the backups in S3 cost by their size'] : []),
  ];
  return [
    ...(restored
      ? [
          `the landing bucket holds full copies of the databases and all the migration's log backups of them${toDisk ? ', and so does each server that backed up to disk, in its backup folder, which keeps them after Clean up too, until you remove them' : ''}`,
        ]
      : []),
    ...(wavePaths(wave).matBacksUp
      ? [
          "MAT's login, which can back up the databases, stays on the servers MAT backed up, with its password in MAT's secret",
        ]
      : []),
    ...(toS3
      ? [
          'each server that backed up straight to S3 keeps the access key it wrote with',
        ]
      : []),
    "MAT can still assume its role, `mat-migration-executor-<project>`, in each server's account",
    ...(networkPath.length > 0
      ? [
          `the ${networkPath.join(' or ')} keeps MAT's network path to the databases open`,
        ]
      : []),
    ...(costs.length > 0 ? [joinWithAnd(costs)] : []),
  ]
    .map(
      (item, index, items) =>
        `- ${item}${index < items.length - 1 ? ';' : '.'}`,
    )
    .join('\n');
}

export function whatStaysInAws(wave: IWave): string {
  const redeploys = wavePlatforms(wave).map(
    (platform) =>
      `\`npx cdk deploy --exclusively <project>-${TARGET_DATABASES[platform].stackSuffix}\``,
  );
  const dms = waveHas(wave, withCustomerDms)
    ? ' For a server migrated with DMS, `<project>-network` keeps its NAT gateway, which goes on costing by the hour, and its account keeps `dms-vpc-role` and `dms-cloudwatch-logs-role`, since other DMS projects in it may use them.'
    : '';
  return `Each server keeps \`<project>-network\` and its database's stack, with the database and its admin secret.${dms} To deploy its database again later, deploy only that stack from its project, so no migration stack is created again: ${redeploys.join(' or ')}${redeploys.length > 1 ? ', by its target' : ''}, ${ADD_REQUIRED_CONTEXT}.`;
}
