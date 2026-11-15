/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import {
  buildOtherSessionsSql,
  buildOutsideDatabasesSql,
  buildReadOnlySql,
  buildRowCountsSql,
  buildSetReadWriteSql,
  buildUsersWithoutLoginSql,
} from '../execution-runtime/cutover-tsql-templates.js';
import { targetDbSecretName } from '../execution-runtime/target-db-secret.js';
import { escapeMarkdown } from '../utils/markdown.js';
import {
  assertSafeServer,
  connectsThroughClientVpn,
  targetDatabase,
  targetStackName,
  type IWavePaths,
  type IWaveServer,
} from './sqlserver-guidance-wave.js';
import {
  allDatabases,
  commandLines,
  databaseList,
  deploymentSection,
  numbered,
  oneOrSeveral,
  type ICommandBlock,
} from './sqlserver-guidance-sections.js';

const TRANSFER_LOGINS_DOCS =
  'https://learn.microsoft.com/troubleshoot/sql/database-engine/security/transfer-logins-passwords-between-instances';
const RDS_AGENT_DOCS =
  'https://docs.aws.amazon.com/AmazonRDS/latest/UserGuide/Appendix.SQLServer.CommonDBATasks.Agent.html';
const RDS_DATABASE_MAIL_DOCS =
  'https://docs.aws.amazon.com/AmazonRDS/latest/UserGuide/SQLServer.DBMail.html';
const RDS_TLS_DOCS =
  'https://docs.aws.amazon.com/AmazonRDS/latest/UserGuide/SQLServer.Concepts.General.SSL.Using.html';

const SET_UP_STEP = 'Set up the servers';
const READY_STEP = 'Ready to cut over';
const MIGRATE_TO_CUTOVER_STEP = 'Migrate up to the cutover';
const STOP_STEP = 'Stop the applications';
const SWITCH_STEP = 'Switch the applications to RDS';

export function readyToCutOverLine({ serverName, plan }: IWaveServer): string {
  return `- **${escapeMarkdown(serverName)}**: ${databaseList(plan)}`;
}

export function stopApplicationsSection(server: IWaveServer): string {
  const { serverName, plan, backedUpByMat, usesNativeBackup } = server;
  const name = escapeMarkdown(serverName);
  const stop = `Stop every application that writes to ${allDatabases(server)}, or put it into maintenance mode.`;
  if (!usesNativeBackup) {
    return [`### ${name} · you migrate it another way`, '', stop, ''].join(
      '\n',
    );
  }
  return [
    `### ${name} · ${backedUpByMat ? 'MAT migrates it' : 'you back it up, MAT restores it'}`,
    '',
    ...commandLines(
      plan,
      numbered([
        [{ intro: `**${stop}**` }],
        [
          {
            intro: `**Check that nothing else is connected to ${oneOrSeveral(plan.databaseNames, 'it', 'them')}**: this query, on ${name}, should list nothing. Close what it lists.`,
            language: 'sql',
            build: buildOtherSessionsSql,
          },
          {
            intro: `Or, if something might reconnect, make ${oneOrSeveral(plan.databaseNames, 'it', 'them')} read-only:`,
            language: 'sql',
            build: buildReadOnlySql,
          },
        ],
      ]),
    ),
  ].join('\n');
}

export const STOP_APPLICATIONS_INTRO = `Each server's query below lists what is still connected to its databases: application connections, query windows, and SQL Server Agent jobs that use them. If something might reconnect, such as a job you cannot stop, make the databases read-only instead: that disconnects everything and rolls back open transactions, and the final log backups can then be taken whatever is connected. They come online read-only on RDS too, and **${SWITCH_STEP}** sets them back.`;

/** The page before the downtime where you prepare the server's target. */
function preDowntimeStep({ usesNativeBackup }: IWaveServer): string {
  return usesNativeBackup ? READY_STEP : MIGRATE_TO_CUTOVER_STEP;
}

/** What the pages before the downtime have you do on each target, said once. */
export function preDowntimeIntro(
  servers: IWaveServer[] = [],
  { whileMatRestores }: { readonly whileMatRestores: boolean },
): string {
  const from = servers.some(connectsThroughClientVpn)
    ? "on this computer, through the server's VPN"
    : "from a computer on the applications' network";
  const onRds = servers.some(({ targetPlatform }) => targetPlatform === 'rds');
  return `## Before the maintenance window

Do this for each server${whileMatRestores ? ' while you wait' : ''}. Connect to its database in AWS with Management Studio ${from}, using the address and admin login its first steps below find.

- **Logins**: the migrated databases have their users but not their logins. On the source, create Microsoft's \`sp_help_revlogin\` with the script in [Transfer logins and passwords between instances](${TRANSFER_LOGINS_DOCS}), then run \`EXEC sp_help_revlogin;\`. It prints a \`CREATE LOGIN\` statement for every login, with the SID and password that match the users in the migrated databases. Run on the database in AWS the statements for the logins the applications use.${onRds ? ' RDS refuses logins in the `sysadmin` role, and Windows logins work there only once the instance is joined to AWS Managed Microsoft AD.' : ''}
- **Jobs, linked servers and Database Mail**: recreate in AWS those the applications need${onRds ? `, on RDS as [SQL Server Agent on RDS](${RDS_AGENT_DOCS}) and [Database Mail on RDS](${RDS_DATABASE_MAIL_DOCS}) describe` : ''}.
`;
}

/** Each target's address, logins and server objects, while the source still runs. */
export function preDowntimeSteps(server: IWaveServer): ICommandBlock[][] {
  const name = escapeMarkdown(server.serverName);
  return [
    targetAddressStep(server),
    [
      {
        intro: `**Create the logins the applications use** on ${targetDatabase(server).label}, as **Logins** above says.`,
      },
    ],
    [
      {
        intro: `**Recreate what the applications rely on outside the databases**: this query, on ${name}, lists its SQL Server Agent jobs${server.usesNativeBackup ? " other than MAT's" : ''}, linked servers and Database Mail profiles.`,
        language: 'sql',
        build: (plan) =>
          buildOutsideDatabasesSql(plan, {
            withMatLogBackupJob: server.usesNativeBackup,
          }),
      },
    ],
  ];
}

export function readyToCutOverSection(server: IWaveServer): string {
  return deploymentSection(server, numbered(preDowntimeSteps(server)));
}

export function switchApplicationsIntro(servers: IWaveServer[] = []): string {
  const steps = [...new Set(servers.map(preDowntimeStep))];
  const onRds = servers.some(({ targetPlatform }) => targetPlatform === 'rds');
  return `The applications reach their databases through the rule and route from **Deploy infrastructure**. If you have not added the rule yet, add it as that page says, then run its deploy command again. Connect to each server's database in AWS as on ${(steps.length > 0 ? steps : [READY_STEP]).map((step) => `**${step}**`).join(' or ')}.${onRds ? ` Applications that check RDS's certificate need its certificate authority: see [Using SSL with RDS for SQL Server](${RDS_TLS_DOCS}).` : ''}`;
}

export function switchApplicationsSection(server: IWaveServer): string {
  const { serverName, plan } = server;
  const name = escapeMarkdown(serverName);
  const { label } = targetDatabase(server);
  const earlier = preDowntimeStep(server);
  return deploymentSection(
    server,
    numbered([
      [
        {
          intro: `**Check that every database user has its login**: this query, on ${label}, should list nothing. Create the logins it lists as on **${earlier}**.`,
          language: 'sql',
          build: buildUsersWithoutLoginSql,
        },
      ],
      ...(server.usesNativeBackup
        ? [
            [
              {
                intro: `**If you made ${databaseList(plan)} read-only on ${STOP_STEP}, set ${oneOrSeveral(plan.databaseNames, 'it', 'them')} back on ${label}:**`,
                language: 'sql',
                build: buildSetReadWriteSql,
              },
            ],
            [
              {
                intro: `**Check that every row arrived**: run this on ${name} and on ${label}. The lists should match. If a table has fewer rows on ${label}, a log backup was not restored: roll back, as below.`,
                language: 'sql',
                build: buildRowCountsSql,
              },
            ],
          ]
        : []),
      [
        {
          intro: `**Point the applications at ${label}**, at the address and port from **${earlier}**, with their logins.`,
        },
      ],
      [
        {
          intro:
            '**Check that the applications work**: reads, writes, and their scheduled jobs.',
        },
      ],
    ]),
  );
}

/** Back to the source servers, until Clean up. */
export function rollbackSection(paths: IWavePaths): string {
  const native = paths.matBacksUp || paths.youBackUp;
  return [
    '## To roll back',
    '',
    'If a row count differs, or an application does not work in AWS:',
    '',
    '1. Point the applications at the source servers again.',
    ...(native
      ? [
          `2. If you made their databases read-only on **${STOP_STEP}**, run \`ALTER DATABASE [<database>] SET READ_WRITE;\` for each on the source.`,
          `3. Turn back on the log backups you turned off on **${SET_UP_STEP}**.`,
        ]
      : []),
    '',
  ].join('\n');
}

function targetAddressStep(server: IWaveServer): ICommandBlock[] {
  assertSafeServer(server);
  const { region, plan, targetPlatform } = server;
  const outputs = (keys: string[]) =>
    `aws cloudformation describe-stacks --region ${region} --stack-name ${targetStackName(server)} --query "Stacks[0].Outputs[?${keys.map((key) => `OutputKey=='${key}'`).join(' || ')}].[OutputKey,OutputValue]" --output text`;
  const endpoint = outputs(['EndpointAddress', 'EndpointPort']);
  switch (targetPlatform) {
    case 'rds':
      return [
        {
          intro:
            "**Find the database's address and admin login.** With credentials for the target account, the first command prints its address and port, the second its admin login and password:",
          language: 'bash',
          build: () =>
            [
              endpoint,
              `aws secretsmanager get-secret-value --region ${region} --secret-id ${targetDbSecretName(plan.projectName)} --query SecretString --output text`,
            ].join('\n'),
        },
      ];
    case 'rds-custom':
      return [
        {
          intro: `**Find the database's address and admin login.** With credentials for the target account, this prints its address and port. Its admin login is the \`masterUsername\` in the project's \`src/stacks/rds-custom-stack.ts\`, with the password you set there on **Deploy infrastructure**:`,
          language: 'bash',
          build: () => endpoint,
        },
      ];
    case 'ec2':
      return [
        {
          intro:
            "**Find the database's address.** With credentials for the target account, this prints the instance's private IP address. SQL Server listens on the port you installed it with, and its admin login is the one you set then:",
          language: 'bash',
          build: () => outputs(['PrivateIp']),
        },
      ];
  }
}
