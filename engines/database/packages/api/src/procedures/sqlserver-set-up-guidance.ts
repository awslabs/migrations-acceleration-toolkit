/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import {
  BACKUP_LOGIN,
  buildBackupDestinationSql,
  buildServerSetupSql,
  LINUX_CA_FOLDER,
  readS3BackupKeyCommand,
  RESET_BACKUP_LOGIN_PASSWORD_SQL,
} from '../execution-runtime/backup-setup-tsql-templates.js';
import {
  buildOtherLogBackupsSql,
  OTHER_LOG_BACKUPS_DAYS,
} from '../execution-runtime/backup-history-tsql-templates.js';
import { buildSourceChecksSql } from '../execution-runtime/backup-preflight-tsql-templates.js';
import { logBackupJobName } from '../execution-runtime/log-backup-tsql-templates.js';
import {
  assertSafePlan,
  s3Host,
} from '../execution-runtime/native-backup-locations.js';
import { sourceDbSecretName } from '../execution-runtime/source-db-secret.js';
import type { IServerBackupPlan } from '../execution-runtime/native-backup-plan.js';
import { isAwsDeployment } from '../dbc-calculator/config.js';
import { matVpcCidr } from './target-vpc.js';
import { escapeMarkdown } from '../utils/markdown.js';
import {
  assertSafeServer,
  backsUpStraightToS3,
  backsUpToS3,
  onWindows,
  uploadsFromItsDisk,
  waveHas,
  type IWave,
  type IWaveServer,
} from './sqlserver-guidance-wave.js';
import {
  backupDestination,
  databaseList,
  numbered,
  oneOrSeveral,
  serverSection,
  type ICommandBlock,
} from './sqlserver-guidance-sections.js';
import { scheduledUploadStep } from './sqlserver-upload-guidance.js';
import { OTHER_LOG_BACKUPS_STEP } from './sqlserver-step-titles.js';

const SOURCE_LOGIN_FILE = 'mat-login.json';
const SOURCE_LOGIN_JSON = JSON.stringify(
  {
    host: '<source host>',
    port: 1433,
    username: BACKUP_LOGIN,
    password: '<password>',
    trustServerCertificate: false,
  },
  null,
  2,
);
const AMAZON_ROOT_CA_URL =
  'https://www.amazontrust.com/repository/AmazonRootCA1.pem';

export function setUpServerSection(server: IWaveServer): string {
  const steps = [
    networkPathsStep(server),
    ...(backsUpToS3(server.plan) ? [s3BackupKeyStep(server)] : []),
    setupScriptStep(server),
    ...(server.backedUpByMat ? [sourceSecretStep(server)] : []),
    backsUpToS3(server.plan)
      ? linuxCertificateStep(server)
      : scheduledUploadStep(server),
    // MAT checks a source it logs in to itself, in Check the servers.
    ...(server.backedUpByMat ? [] : [sourceChecksStep(server)]),
    findOtherLogBackupsStep(server),
    turnOffOtherLogBackupsStep(server),
  ];
  return serverSection(server, numbered(steps), backupDestination(server));
}

const STS_ENDPOINTS_DOC =
  'https://docs.aws.amazon.com/sdkref/latest/guide/feature-sts-regionalized-endpoints.html';
const PRIVATE_AWS_ACCESS_DOC =
  'https://docs.aws.amazon.com/vpc/latest/privatelink/privatelink-access-aws-services.html';
const VPC_CONNECTIVITY_DOC =
  'https://docs.aws.amazon.com/whitepapers/latest/aws-vpc-connectivity-options/network-to-amazon-vpc-connectivity-options.html';
const SQL_SERVER_FIREWALL_DOC =
  'https://learn.microsoft.com/en-us/sql/sql-server/install/configure-the-windows-firewall-to-allow-sql-server-access';

function networkPathsStep({
  serverName,
  plan,
  backedUpByMat,
}: IWaveServer): ICommandBlock[] {
  const name = escapeMarkdown(serverName);
  const sts = backsUpToS3(plan)
    ? ''
    : `, and [AWS STS](${STS_ENDPOINTS_DOC}) at \`sts.${plan.region}.amazonaws.com\`, through which its upload takes on its role`;
  const mat = backedUpByMat
    ? ` MAT logs in to it to back it up, so also let ${matPathToSource(plan)}. Never expose SQL Server to the internet.`
    : '';
  return [
    {
      intro: `**Open its network paths.** ${name} sends its backups to S3 over HTTPS, port 443: let it reach \`${s3Host(plan)}\`${sts}. Without internet access, it can reach AWS through [interface endpoints](${PRIVATE_AWS_ACCESS_DOC}) over a VPN or Direct Connect.${mat}`,
    },
  ];
}

function matPathToSource(plan: IServerBackupPlan): string {
  const port =
    !backsUpToS3(plan) && onWindows(plan)
      ? `[its SQL Server port](${SQL_SERVER_FIREWALL_DOC})`
      : 'its SQL Server port';
  if (!isAwsDeployment()) return `this computer reach ${port}`;
  const range = matVpcCidr();
  return `MAT's VPC${range ? `, \`${range}\`,` : ''} reach ${port} through [a VPN or Direct Connect](${VPC_CONNECTIVITY_DOC}), or peering`;
}

const RUNNING_THE_SCRIPTS = `## Running the scripts

Run each script and query in SQL Server Management Studio, connected to the server as a login in the sysadmin role, such as \`sa\`: choose **New Query**, paste it, and choose **Execute**. The **Messages** tab shows \`Commands completed successfully.\` when a script works. Without Management Studio, save it in a file and run \`sqlcmd -S <host> -U <sysadmin login> -b -i <file>\`, which asks for the login's password; \`-E\` instead of \`-U <sysadmin login>\` uses your Windows login, and \`-C\` accepts the self-signed certificate SQL Server makes for itself.
`;

function logBackupsSection(wave: IWave): string {
  const whereTheyStay = [
    ...(waveHas(wave, uploadsFromItsDisk)
      ? [
          "- Servers that back up to disk keep them in each database's `logs` folder, and you manage that space. The scheduled upload also copies them to the landing bucket.",
        ]
      : []),
    ...(waveHas(wave, backsUpStraightToS3)
      ? [
          '- Servers that back up to S3 write them straight to the landing bucket.',
        ]
      : []),
  ];
  return [
    "## MAT's log backups replace yours until the cutover",
    '',
    `From the full backup until the cutover, only MAT's job may back up these databases' logs. RDS restores them in order, and any other log backup that isn't COPY_ONLY breaks the chain. MAT never deletes them${whereTheyStay.length > 0 ? ':' : '.'}`,
    ...(whereTheyStay.length > 0 ? ['', ...whereTheyStay] : []),
    '',
    '**Clean up** deletes the bucket, and says how to copy them out first. If these log backups feed log shipping for disaster recovery, it stops until the cutover.',
    '',
  ].join('\n');
}

/** What every server's steps have in common, said once above them. */
export function setUpSharedSections(wave: IWave): string {
  return [logBackupsSection(wave), RUNNING_THE_SCRIPTS].join('\n');
}

function sourceChecksStep(server: IWaveServer): ICommandBlock[] {
  const { serverName, plan, targetMajorVersion } = server;
  assertSafePlan(plan);
  const name = escapeMarkdown(serverName);
  const freeSpace = onWindows(plan)
    ? `\`dir "${plan.backupFolder}"\`, whose last line shows the bytes free,`
    : `\`df -h "${plan.backupFolder}"\``;
  return [
    {
      intro: `**Check that ${name} can be migrated this way.** Run this query on ${name}. Every row should say \`PASS\`; a \`FAIL\` says what is wrong:`,
      language: 'sql',
      build: (backupPlan) =>
        buildSourceChecksSql(backupPlan, targetMajorVersion),
    },
    ...(backsUpToS3(plan)
      ? []
      : [
          {
            intro: `The \`INFO\` row \`Space for the full backups in ${plan.backupFolder}\` says how much space the full backups can take at most. Check that \`${plan.backupFolder}\` has that much free, with ${freeSpace} on ${name}. Where msdb has a database's log backups from the last day, a \`Log backups of … in the last day\` row says how much they came to: roughly what MAT's log backups add to its \`logs\` folder each day. They stay there until you remove them, so keep room for them too.`,
          },
        ]),
  ];
}

function setupScriptStep({
  serverName,
  plan,
  backedUpByMat,
}: IWaveServer): ICommandBlock[] {
  const name = escapeMarkdown(serverName);
  const toS3 = backsUpToS3(plan);
  const destination = toS3
    ? 'the credential SQL Server writes to S3 with'
    : 'the backup folders';
  const creates = backedUpByMat
    ? `MAT's login, with only the permissions MAT needs, and ${destination}`
    : destination;
  const recoveryModel = oneOrSeveral(
    plan.databaseNames,
    `switches ${databaseList(plan)} to the FULL recovery model if it is in SIMPLE`,
    `switches any of ${databaseList(plan)} that are in the SIMPLE recovery model to FULL`,
  );
  const replacements = [
    ...(backedUpByMat
      ? [
          "- `<password>` with a password you choose for MAT's login: at least 8 characters, with upper- and lowercase letters and digits, and no quotes or backslashes.",
        ]
      : []),
    ...(toS3
      ? [
          `- \`<access key id>\` and \`<secret access key>\` with the \`accessKeyId\` and \`secretAccessKey\` that **Read the access key the IaC created for ${name}'s backups to S3** printed.`,
        ]
      : []),
  ];
  const secrets = [
    ...(backedUpByMat ? ['a password'] : []),
    ...(toS3 ? ['a key'] : []),
  ];
  return [
    {
      intro: `**Run this setup script on ${name}.** It creates ${creates}. It also ${recoveryModel}. Running it again is safe:`,
      language: 'sql',
      placeholders: [
        ...(backedUpByMat ? ['<password>'] : []),
        ...(toS3 ? ['<access key id>', '<secret access key>'] : []),
      ],
      build: backedUpByMat ? buildServerSetupSql : buildBackupDestinationSql,
    },
    ...(replacements.length > 0
      ? [
          {
            intro: [
              replacements.length === 1
                ? `In it, replace ${replacements[0].slice(2)}`
                : ['In it, replace:', '', ...replacements].join('\n'),
              ...(backedUpByMat
                ? [
                    `It keeps the password of a \`${BACKUP_LOGIN}\` login already on ${name}, such as one from an earlier run. To give that login the password you chose, also run \`${RESET_BACKUP_LOGIN_PASSWORD_SQL}\`, with \`<password>\` replaced the same way.`,
                  ]
                : []),
              `Don't keep the script once it has run, as it holds ${secrets.join(' and ')}: close it unsaved, or delete its file.`,
            ].join('\n\n'),
          },
        ]
      : []),
  ];
}

function s3BackupKeyStep(server: IWaveServer): ICommandBlock[] {
  return [
    {
      intro: `**Read the access key the IaC created for ${escapeMarkdown(server.serverName)}'s backups to S3**, in a terminal with credentials for the target account. The setup script needs it:`,
      language: 'bash',
      build: readS3BackupKeyCommand,
    },
  ];
}

function sourceSecretStep(server: IWaveServer): ICommandBlock[] {
  assertSafeServer(server);
  const { serverName, region, plan } = server;
  const host = isAwsDeployment()
    ? "the source's host name or IP address, as MAT reaches it from its VPC."
    : "the source's host name or IP address, as this computer reaches it.";
  return [
    {
      intro: `**Give MAT its login.** Save this in a file named \`${SOURCE_LOGIN_FILE}\`, with these values for ${escapeMarkdown(serverName)}:`,
      language: 'json',
      placeholders: [
        '<source host>',
        '<password>',
        'port',
        'trustServerCertificate',
      ],
      build: () => SOURCE_LOGIN_JSON,
    },
    {
      intro: [
        `- \`host\`: ${host}`,
        "- `password`: the password you chose for MAT's login in the setup script.",
        "- `port`: SQL Server's TCP port, 1433 unless it listens on another, as a named instance usually does: SQL Server Configuration Manager shows it under **SQL Server Network Configuration**, the instance's **Protocols**, **TCP/IP**, **IP Addresses**, **IPAll**.",
        '- `trustServerCertificate`: `true` if SQL Server uses the self-signed certificate it makes for itself, which it does unless someone installed one for it. The connection stays encrypted, but MAT cannot then verify that it is talking to your server.',
        '',
        "Then, in its folder, put it in MAT's secret and delete it, with credentials for the target account:",
      ].join('\n'),
      language: 'bash',
      build: () =>
        `aws secretsmanager put-secret-value --region ${region} --secret-id ${sourceDbSecretName(plan.projectName)} --secret-string file://${SOURCE_LOGIN_FILE} && rm ${SOURCE_LOGIN_FILE}`,
    },
  ];
}

function linuxCertificateStep({ serverName }: IWaveServer): ICommandBlock[] {
  const name = escapeMarkdown(serverName);
  const certificate = `${LINUX_CA_FOLDER}/AmazonRootCA1.crt`;
  return [
    {
      intro: `**Check whether ${name} runs SQL Server on Linux.** Run this query on it:`,
      language: 'sql',
      build: () => 'SELECT host_platform FROM sys.dm_os_host_info;',
    },
    {
      intro: `If it returns \`Linux\` and \`${certificate}\` is missing, SQL Server needs Amazon's certificate authority there to back up to S3, and reads it only when it starts. **Installing it restarts SQL Server, which is downtime**: ${name}'s databases are unavailable for about a minute, and open transactions roll back. In a maintenance window agreed for ${name}, run this on it:`,
      language: 'bash',
      build: () =>
        [
          `sudo mkdir -p ${LINUX_CA_FOLDER}`,
          `sudo curl -fsSL -o ${certificate} ${AMAZON_ROOT_CA_URL}`,
          `sudo chmod 644 ${certificate}`,
          'sudo systemctl restart mssql-server',
        ].join('\n'),
    },
  ];
}

const FIND_OTHER_LOG_BACKUPS_STEP = 'Find the other log backups';

function findOtherLogBackupsStep({
  serverName,
  plan,
  backedUpByMat,
}: IWaveServer): ICommandBlock[] {
  return [
    {
      intro: `**${FIND_OTHER_LOG_BACKUPS_STEP}.** This query, on ${escapeMarkdown(serverName)}, lists the log backups of ${databaseList(plan)} that something else took in the last ${OTHER_LOG_BACKUPS_DAYS} days, with the login and the tool:`,
      language: 'sql',
      build: buildOtherLogBackupsSql,
    },
    ...(backedUpByMat
      ? [
          {
            intro: `A row by \`${BACKUP_LOGIN}\`, MAT's login, is MAT's own, from an earlier run that backed up somewhere else. It needs nothing turned off, unless SQL Server Agent still has a \`MAT log backups\` job from that run under another name than \`${logBackupJobName(plan.projectName)}\`, which MAT replaces before its full backup.`,
          },
        ]
      : []),
  ];
}

function turnOffOtherLogBackupsStep({
  serverName,
  plan,
}: IWaveServer): ICommandBlock[] {
  return [
    {
      intro: `**${OTHER_LOG_BACKUPS_STEP}**, right before you click **Proceed**: until MAT's log backup job starts, nothing backs up the logs of ${databaseList(plan)}. On ${escapeMarkdown(serverName)}, turn off each one **${FIND_OTHER_LOG_BACKUPS_STEP}** listed, or set it to take COPY_ONLY log backups. To turn off a SQL Server Agent job, in **Object Explorer** open **SQL Server Agent**, then **Jobs**, right-click it and choose **Disable**. A maintenance plan runs as a job named after it, such as \`<plan>.Subplan_1\`.`,
    },
  ];
}
