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
  localBackupFolder,
  pathSeparator,
} from '../execution-runtime/native-backup-locations.js';
import {
  FULL_BACKUP_FOLDER,
  LOG_BACKUP_FOLDER,
} from '../execution-runtime/native-backup-layout.js';
import { escapeMarkdown } from '../utils/markdown.js';
import {
  assertSafeServer,
  backsUpToS3,
  connectsThroughClientVpn,
  onWindows,
  SYNC_STACK_CONTENTS,
  TARGET_DATABASES,
  wavePaths,
  wavePlatforms,
  withSyncStack,
  type IWave,
  type IWaveServer,
} from './sqlserver-guidance-wave.js';
import {
  commandLines,
  databaseList,
  numbered,
  oneOrSeveral,
  type ICommandBlock,
} from './sqlserver-guidance-sections.js';
import { uploadRemovalStep } from './sqlserver-upload-guidance.js';
import {
  ADD_REQUIRED_CONTEXT,
  migrationStackNames,
  migrationStacksDeletionCommands,
} from './migration-stacks.js';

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
        ...(toS3
          ? []
          : [
              uploadRemovalStep(server),
              ...(hasDatabases ? [localBackupsRemovalStep(server)] : []),
            ]),
        ...(backedUpByMat && hasDatabases
          ? [
              [
                {
                  intro:
                    "**Remove MAT's user from the databases on RDS**, which the backups brought across. Run this on RDS, connected as on **Ready to cut over**:",
                  language: 'sql',
                  build: buildDropBackupUserSql,
                },
              ],
            ]
          : []),
        ...(connectsThroughClientVpn(server)
          ? []
          : [peeringRemovalStep(server)]),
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

function localBackupsRemovalStep({
  serverName,
  plan,
}: IWaveServer): ICommandBlock[] {
  assertSafePlan(plan);
  const separator = pathSeparator(plan.backupFolder);
  const windows = onWindows(plan);
  const folders = plan.databaseNames.map((databaseName) => {
    const full = localBackupFolder(
      plan.backupFolder,
      databaseName,
      FULL_BACKUP_FOLDER,
    );
    return {
      full,
      logs: localBackupFolder(
        plan.backupFolder,
        databaseName,
        LOG_BACKUP_FOLDER,
      ),
      database: full.slice(0, full.lastIndexOf(separator)),
    };
  });
  return [
    {
      intro: `**Delete the migration's backups on ${escapeMarkdown(serverName)}**, ${windows ? 'in a Command Prompt run as administrator' : 'as a user that can use sudo'}. This removes only the \`full\` and \`logs\` folders the setup script created for each database, then each database's folder if nothing else is in it:`,
      language: windows ? 'bat' : 'bash',
      build: () =>
        folders
          .flatMap(({ full, logs, database }) =>
            windows
              ? [
                  `rmdir /s /q "${full}"`,
                  `rmdir /s /q "${logs}"`,
                  `rmdir "${database}"`,
                ]
              : [`sudo rm -r "${full}" "${logs}"`, `sudo rmdir "${database}"`],
          )
          .join('\n'),
    },
  ];
}

function peeringRemovalStep(server: IWaveServer): ICommandBlock[] {
  assertSafeServer(server);
  const { serverName, region } = server;
  return [
    {
      intro: `**Remove MAT's peering with ${escapeMarkdown(serverName)}'s VPC**: delete the peering connection you made between the two VPCs, then the routes to it in both VPCs' route tables:`,
      language: 'bash',
      build: () =>
        `aws ec2 delete-vpc-peering-connection --region ${region} --vpc-peering-connection-id <peering connection ID>`,
    },
  ];
}

/** Last: the steps before it may reach RDS through the VPN it deletes. */
function migrationStackRemovalStep(server: IWaveServer): ICommandBlock[] {
  assertSafeServer(server);
  const { plan, region } = server;
  const vpn = connectsThroughClientVpn(server);
  const stacks = { withSyncStack: withSyncStack(server) };
  const stackNames = migrationStackNames(plan.projectName, stacks);
  const several = stackNames.length > 1;
  return [
    {
      intro: `**Delete the migration's ${several ? 'stacks' : 'stack'} in AWS**, ${stackNames.map((name) => `\`${name}\``).join(' then ')}, with credentials for the target account. ${several ? 'They remove' : 'It removes'} ${removedWithMigrationStack(server)}.${vpn && server.backedUpByMat ? " Delete it only after removing MAT's user from RDS above, which goes through that VPN." : ''} The database and its admin secret stay:`,
      language: 'bash',
      build: () =>
        migrationStacksDeletionCommands(plan.projectName, region, stacks),
    },
    ...(vpn
      ? [{ intro: 'Then delete its profile in the AWS VPN Client.' }]
      : []),
  ];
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
    ...(connectsThroughClientVpn(server) ? ['the VPN into its VPC'] : []),
    ...(withSyncStack(server) ? [SYNC_STACK_CONTENTS] : []),
  ];
  return `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}`;
}

/** What MAT leaves until Clean up, of what the wave's servers have; all of it before MAT knows them. */
export function leftUntilCleanUp(wave: IWave): string {
  const { servers } = wave;
  const has = (test: (server: IWaveServer) => boolean) =>
    servers === undefined || servers.some(test);
  const restored = has(({ usesNativeBackup }) => usesNativeBackup);
  const toDisk = has(
    ({ usesNativeBackup, plan }) => usesNativeBackup && !backsUpToS3(plan),
  );
  const toS3 = has(
    ({ usesNativeBackup, plan }) => usesNativeBackup && backsUpToS3(plan),
  );
  const vpn = has(connectsThroughClientVpn);
  const peering = has(
    (server) => server.usesNativeBackup && !connectsThroughClientVpn(server),
  );
  const networkPath = [
    ...(vpn ? ['VPN'] : []),
    ...(peering ? ['peering'] : []),
  ];
  const costs = [
    ...(vpn ? ['each VPN costs from about $0.10 an hour'] : []),
    ...(restored ? ['the backups in S3 by their size'] : []),
  ];
  return [
    ...(restored
      ? [
          `the landing bucket holds full copies of the databases${toDisk ? ', and so does each server that backed up to disk' : ''}`,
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
    ...(costs.length > 0
      ? [
          costs.length === 1 && restored
            ? 'the backups in S3 cost by their size'
            : costs.join(', and '),
        ]
      : []),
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
  return `Each server keeps \`<project>-network\` and its database's stack, with the database and its admin secret. To deploy its database again later, deploy only that stack from its project, so the migration's stack is not created again: ${redeploys.join(' or ')}${redeploys.length > 1 ? ', by its target' : ''}, ${ADD_REQUIRED_CONTEXT}.`;
}
