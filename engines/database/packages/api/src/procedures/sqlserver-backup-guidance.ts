/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import {
  buildLogBackupJobSql,
  buildManualFinalLogBackupSql,
  buildRemoveLogBackupJobSql,
  logBackupJobName,
} from '../execution-runtime/log-backup-tsql-templates.js';
import { buildManualFullBackupSql } from '../execution-runtime/full-backup-tsql-templates.js';
import { stripeCount } from '../execution-runtime/native-backup-locations.js';
import { uploadIntervalMinutes } from '../execution-runtime/backup-upload-commands.js';
import { FINAL_LOG_BACKUP_SUFFIX } from '../execution-runtime/native-backup-layout.js';
import { escapeMarkdown } from '../utils/markdown.js';
import {
  backsUpToS3,
  uploadsFromItsDisk,
  type IWave,
  type IWaveServer,
} from './sqlserver-guidance-wave.js';
import {
  backupDestination,
  databaseList,
  deploymentSection,
  numbered,
  serverSection,
} from './sqlserver-guidance-sections.js';
import { finalLogUploadBlock } from './sqlserver-upload-guidance.js';
import { SET_UP_STEP } from './sqlserver-step-titles.js';

/** Where SQL Server writes the backups, for the text around them. */
function backupLocationText({ plan }: IWaveServer): string {
  return backsUpToS3(plan)
    ? `the \`${plan.bucketName}\` bucket`
    : `\`${plan.backupFolder}\``;
}

export function manualFullBackupSection(server: IWaveServer): string {
  const { serverName, plan } = server;
  const name = escapeMarkdown(serverName);
  const location = backupLocationText(server);
  const toS3 = backsUpToS3(plan);
  return serverSection(
    server,
    numbered([
      [
        {
          intro: `**Start the log backup job.** Run this on ${name} as you ran the setup script. It creates the SQL Server Agent job \`${logBackupJobName(plan.projectName)}\`, which backs up the logs of ${databaseList(plan)} into ${location} every ${plan.logBackupIntervalMinutes} minutes. It skips a database whose log chain has not started:`,
          language: 'sql',
          build: buildLogBackupJobSql,
        },
      ],
      [
        {
          intro: `**Take the full backups**, the same way, while the applications keep running. Each database goes into ${stripeCount(plan)} files in ${location}${toS3 ? '' : ', which SQL Server then checks'}. They are COPY_ONLY full backups, which leave your differential base alone. A database with no log chain yet first gets a differential backup to \`NUL\`, or a regular full backup if it never had one: either starts the chain. The **Messages** tab shows the progress, and \`successfully processed\` for each backup when it is done:`,
          language: 'sql',
          build: buildManualFullBackupSql,
        },
      ],
      ...(toS3
        ? []
        : [
            [
              {
                intro: `**Let the upload copy them to S3.** The scheduled upload from **${SET_UP_STEP}** copies them within ${uploadIntervalMinutes(plan)} minutes of the backups finishing. MAT restores them once every file is in S3 and unchanged for ${uploadIntervalMinutes(plan)} minutes.`,
              },
            ],
          ]),
    ]),
    backupDestination(server),
  );
}

export function manualFinalLogBackupSection(server: IWaveServer): string {
  const { serverName, plan } = server;
  const name = escapeMarkdown(serverName);
  return serverSection(
    server,
    numbered([
      [
        {
          intro: `**Remove the log backup job**, so that no log backup comes after the final one. Run this on ${name} as you ran the setup script:`,
          language: 'sql',
          build: buildRemoveLogBackupJobSql,
        },
      ],
      [
        {
          intro: `**Take the final log backups.** Run this the same way. It backs up the logs of ${databaseList(plan)} once more, into ${backupLocationText(server)}. MAT brings a database online after restoring its \`${FINAL_LOG_BACKUP_SUFFIX}.trn\`. The **Messages** tab shows \`BACKUP LOG successfully processed\` for each database, or what is wrong.`,
          language: 'sql',
          build: buildManualFinalLogBackupSql,
        },
      ],
      ...(backsUpToS3(plan) ? [] : [[finalLogUploadBlock(server, 'now')]]),
    ]),
    backupDestination(server),
  );
}

/**
 * The upload commands for the servers whose final log backups wait on their
 * disk for the scheduled upload. Nothing when every server backs up to S3.
 */
export function finalLogUploadSection(
  { servers = [] }: IWave,
  when: string,
): string {
  const onDisk = servers.filter(uploadsFromItsDisk);
  if (onDisk.length === 0) return '';
  return [
    '## Upload the final log backups',
    '',
    `${onDisk.length === 1 ? 'This server backs up to its own disk' : 'These servers back up to their own disks'}, and MAT brings a database online only once an upload has copied its final log backup to S3.`,
    '',
    ...onDisk.map((server) =>
      deploymentSection(server, [finalLogUploadBlock(server, when)]),
    ),
  ].join('\n');
}
