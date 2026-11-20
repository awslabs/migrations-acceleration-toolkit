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
import { logBackupJobName } from '../execution-runtime/log-backup-tsql-templates.js';
import { targetDbSecretName } from '../execution-runtime/target-db-secret.js';
import { REGION_PLACEHOLDER } from '../schema/execution-settings.js';
import { escapeMarkdown } from '../utils/markdown.js';
import {
  assertSafeServer,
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
import {
  DEPLOY_STEP,
  PREPARE_RDS_STEP,
  SET_UP_STEP,
  STOP_STEP,
  SWITCH_STEP,
} from './sqlserver-step-titles.js';

const TRANSFER_LOGINS_DOCS =
  'https://learn.microsoft.com/troubleshoot/sql/database-engine/security/transfer-logins-passwords-between-instances';
const RDS_AGENT_DOCS =
  'https://docs.aws.amazon.com/AmazonRDS/latest/UserGuide/Appendix.SQLServer.CommonDBATasks.Agent.html';
const RDS_DATABASE_MAIL_DOCS =
  'https://docs.aws.amazon.com/AmazonRDS/latest/UserGuide/SQLServer.DBMail.html';
const RDS_TLS_DOCS =
  'https://docs.aws.amazon.com/AmazonRDS/latest/UserGuide/SQLServer.Concepts.General.SSL.Using.html';

export function readyToCutOverLine({ serverName, plan }: IWaveServer): string {
  return `- **${escapeMarkdown(serverName)}**: ${databaseList(plan)}`;
}

const ENABLE_JOBS_STEP = 'Enable the SQL Server Agent jobs';

/** Where Management Studio enables or disables each job. */
function jobsInObjectExplorer(
  action: 'Enable' | 'Disable',
  which = 'each',
): string {
  return `in **Object Explorer** open **SQL Server Agent**, then **Jobs**, right-click ${which} and choose **${action}**`;
}

/** A job left to run on the source writes after the cutover, and its copy in AWS runs too once enabled. */
function disableSourceJobsStep(server: IWaveServer): ICommandBlock[] {
  const name = escapeMarkdown(server.serverName);
  const matJob = server.usesNativeBackup
    ? `, other than MAT's \`${logBackupJobName(server.plan.projectName)}\``
    : '';
  return [
    {
      intro: `**Disable ${name}'s SQL Server Agent jobs that write to ${allDatabases(server)}**${matJob}. Closing their sessions does not stop a job that runs on a schedule: run on ${name} after the cutover, it writes what is then lost, while its copy in AWS runs too once **${SWITCH_STEP}** enables it. On ${name}, ${jobsInObjectExplorer('Disable')}.`,
    },
  ];
}

export function stopApplicationsSection(server: IWaveServer): string {
  const { serverName, plan, backedUpByMat, usesNativeBackup } = server;
  const name = escapeMarkdown(serverName);
  const stop = [
    {
      intro: `**Stop every application that writes to ${allDatabases(server)}, or put it into maintenance mode.**`,
    },
  ];
  if (!usesNativeBackup) {
    return [
      `### ${name} · you migrate it another way`,
      '',
      ...commandLines(plan, numbered([stop, disableSourceJobsStep(server)])),
    ].join('\n');
  }
  return [
    `### ${name} · ${backedUpByMat ? 'MAT migrates it' : 'you back it up, MAT restores it'}`,
    '',
    ...commandLines(
      plan,
      numbered([
        stop,
        disableSourceJobsStep(server),
        [
          {
            intro: `**Close what could still write to ${oneOrSeveral(plan.databaseNames, 'it', 'them')}**: this query, on ${name}, lists every other session connected to ${oneOrSeveral(plan.databaseNames, 'it', 'them')}. Close the applications and jobs among them. A session that only reads, such as a monitoring tool, can stay, unless the database has memory-optimized tables. For such a database, also stop any job or script connected to \`master\` or \`tempdb\` that writes to it by its full name, \`<database>.dbo.<table>\`: this query does not list it.`,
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

export const STOP_APPLICATIONS_INTRO = `Each server's query below lists what is still connected to its databases: application connections, query windows, and SQL Server Agent jobs that use them. Close everything that can write before you proceed. A final log backup goes ahead while other sessions are connected, refusing only while one has a transaction open that wrote to the database, and a write after it is lost when the applications switch over. For a database with memory-optimized tables, close every other session too: no check sees a write to them, and its final log backup, MAT's or yours, refuses to start while anything else is connected. If something might reconnect and write, such as a job you cannot stop, make the databases read-only instead: that disconnects everything and rolls back open transactions. They come online read-only on RDS too, and **${SWITCH_STEP}** sets them back.`;

/** What the server's database in AWS needs before the applications use it, one action a step, while the source still runs. */
export function prepareRdsSection(server: IWaveServer): string {
  const name = escapeMarkdown(server.serverName);
  const inAws = `${name}'s database in AWS`;
  const onRds = server.targetPlatform === 'rds';
  const step = (intro: string): ICommandBlock[] => [{ intro }];
  return deploymentSection(
    server,
    numbered([
      targetAddressStep(server),
      step(
        `**Create \`sp_help_revlogin\` on ${name}.** Run Microsoft's script from [Transfer logins and passwords between instances](${TRANSFER_LOGINS_DOCS}) on ${name}.`,
      ),
      step(
        `**Export ${name}'s logins.** Run \`EXEC sp_help_revlogin;\` on ${name}. It prints a \`CREATE LOGIN\` statement for every login, with the SID and password that the users in the migrated databases match.`,
      ),
      step(
        `**Keep the statements for the logins the applications use.**${onRds ? ' On RDS, leave out logins in the `sysadmin` role, which RDS refuses. Windows logins work there only once the instance is joined to AWS Managed Microsoft AD.' : ''}`,
      ),
      step(`**Run those statements on ${inAws}.**`),
      [
        {
          intro: `**List ${name}'s SQL Server Agent jobs, linked servers and Database Mail profiles.** Run this on ${name}${server.usesNativeBackup ? ", which leaves out MAT's log backup job" : ''}:`,
          language: 'sql',
          build: (plan) =>
            buildOutsideDatabasesSql(plan, {
              withMatLogBackupJob: server.usesNativeBackup,
            }),
        },
      ],
      step(
        `**Recreate the jobs the applications need, each disabled**, on ${inAws}. Set \`@enabled=0\` in each one's \`sp_add_job\`: an enabled job runs on its schedule once its database is online, and can write to it before you have checked its rows. **${SWITCH_STEP}** enables them.${onRds ? ` On RDS, leave out \`@owner_login_name\`, or set it to the admin login, as [SQL Server Agent on RDS](${RDS_AGENT_DOCS}) describes: the admin login is only in \`SQLAgentUserRole\`, so RDS refuses another owner, such as \`sa\` or a domain login.` : ''}`,
      ),
      step(
        `**Recreate the linked servers the applications need**, on ${inAws}.`,
      ),
      step(
        `**Recreate the Database Mail profiles the applications need**, on ${inAws}.${onRds ? ` On RDS, [Database Mail on RDS](${RDS_DATABASE_MAIL_DOCS}) describes how.` : ''}`,
      ),
    ]),
  );
}

export function switchApplicationsIntro(servers: IWaveServer[] = []): string {
  const onRds = servers.some(({ targetPlatform }) => targetPlatform === 'rds');
  return `The applications reach their databases through the rule and route from **${DEPLOY_STEP}**. If you have not added the rule yet, add it as that page says, then run its deploy command again.${onRds ? ` Applications that check RDS's certificate need its certificate authority: see [Using SSL with RDS for SQL Server](${RDS_TLS_DOCS}).` : ''}`;
}

export function switchApplicationsSection(server: IWaveServer): string {
  const { serverName, plan } = server;
  const name = escapeMarkdown(serverName);
  const { label } = targetDatabase(server);
  return deploymentSection(
    server,
    numbered([
      [
        {
          intro: `**Check that every database user has its login**: this query, on ${label}, should list nothing. Create the logins it lists as on **${PREPARE_RDS_STEP}**.`,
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
          intro:
            server.targetPlatform === 'ec2'
              ? `**Point the applications at ${label}**, with their logins. With credentials for the target account, this prints the instance's private IP address; SQL Server listens there on the port you installed it with:`
              : `**Point the applications at ${label}**, with their logins. With credentials for the target account, this prints its address and port:`,
          language: 'bash',
          placeholders: regionPlaceholders(server),
          build: () => targetAddressCommand(server),
        },
      ],
      [
        {
          intro: `**${ENABLE_JOBS_STEP}** you created disabled on **${PREPARE_RDS_STEP}**: on ${label}, ${jobsInObjectExplorer('Enable')}.`,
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
  const steps = [
    'Point the applications at the source servers again.',
    `Disable the jobs you enabled with **${ENABLE_JOBS_STEP}**, so that they do not run in AWS as well: on each server's database in AWS, ${jobsInObjectExplorer('Disable')}.`,
    ...(native
      ? [
          `If you made their databases read-only on **${STOP_STEP}**, run \`ALTER DATABASE [<database>] SET READ_WRITE;\` for each on the source.`,
          `Turn back on the log backups you turned off on **${SET_UP_STEP}**.`,
        ]
      : []),
    `Enable again, on each source server, only the SQL Server Agent jobs you disabled on **${STOP_STEP}**, and leave off any that were already off before then: ${jobsInObjectExplorer('Enable', 'each of those jobs')}.`,
  ];
  return [
    '## To roll back',
    '',
    'If a row count differs, or an application does not work in AWS:',
    '',
    ...steps.map((step, index) => `${index + 1}. ${step}`),
    '',
  ].join('\n');
}

/** The command that prints the address and port of the server's database in AWS, or on EC2 the instance's private IP address. */
function targetAddressCommand(server: IWaveServer): string {
  assertSafeServer(server);
  const keys =
    server.targetPlatform === 'ec2'
      ? ['PrivateIp']
      : ['EndpointAddress', 'EndpointPort'];
  return `aws cloudformation describe-stacks --region ${server.region} --stack-name ${targetStackName(server)} --query "Stacks[0].Outputs[?${keys.map((key) => `OutputKey=='${key}'`).join(' || ')}].[OutputKey,OutputValue]" --output text`;
}

function regionPlaceholders({ region }: IWaveServer): string[] {
  return region === REGION_PLACEHOLDER ? [REGION_PLACEHOLDER] : [];
}

function targetAddressStep(server: IWaveServer): ICommandBlock[] {
  assertSafeServer(server);
  const { region, plan, targetPlatform } = server;
  const placeholders = regionPlaceholders(server);
  switch (targetPlatform) {
    case 'rds':
      return [
        {
          intro:
            "**Find the database's address and admin login.** With credentials for the target account, the first command prints its address and port, the second its admin login and password:",
          language: 'bash',
          placeholders,
          build: () =>
            [
              targetAddressCommand(server),
              `aws secretsmanager get-secret-value --region ${region} --secret-id ${targetDbSecretName(plan.projectName)} --query SecretString --output text`,
            ].join('\n'),
        },
      ];
    case 'rds-custom':
      return [
        {
          intro: `**Find the database's address and admin login.** With credentials for the target account, this prints its address and port. Its admin login is the \`masterUsername\` in the project's \`src/stacks/rds-custom-stack.ts\`, with the password you set there on **${DEPLOY_STEP}**:`,
          language: 'bash',
          placeholders,
          build: () => targetAddressCommand(server),
        },
      ];
    case 'ec2':
      return [
        {
          intro:
            "**Find the database's address.** With credentials for the target account, this prints the instance's private IP address. SQL Server listens on the port you installed it with, and its admin login is the one you set then:",
          language: 'bash',
          placeholders,
          build: () => targetAddressCommand(server),
        },
      ];
  }
}
