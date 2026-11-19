/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import {
  buildUploadCommands,
  uploadIntervalMinutes,
} from '../execution-runtime/backup-upload-commands.js';
import { type IServerBackupPlan } from '../execution-runtime/native-backup-plan.js';
import { stallMinutes } from '../execution-runtime/finish-restore.js';
import { assertSafePlan } from '../execution-runtime/native-backup-locations.js';
import { assertProjectName } from '../execution-runtime/project-scoped-names.js';
import { LOG_BACKUP_FOLDER } from '../execution-runtime/native-backup-layout.js';
import { escapeMarkdown } from '../utils/markdown.js';
import { onWindows, type IWaveServer } from './sqlserver-guidance-wave.js';
import {
  inlineCode,
  localFolders,
  type ICommandBlock,
} from './sqlserver-guidance-sections.js';
import { FINISH_RESTORE_STEP } from './sqlserver-step-titles.js';

const UPLOAD_POLICY_FILE = 'mat-upload-policy.json';

export function scheduledUploadStep({
  serverName,
  plan,
}: IWaveServer): ICommandBlock[] {
  assertSafePlan(plan);
  const name = escapeMarkdown(serverName);
  const windows = onWindows(plan);
  const minutes = uploadIntervalMinutes(plan);
  return [
    {
      intro: `**Copy the backups to S3 every ${minutes} minutes.** SQL Server writes them to \`${plan.backupFolder}\`, and MAT restores them from the \`${plan.bucketName}\` bucket, so a scheduled task on ${name} copies them there with the AWS CLI. It only copies: it deletes nothing on ${name} or in S3. Every log backup stays in its database's \`${LOG_BACKUP_FOLDER}\` folder until you remove it: ${inlineCode(localFolders(plan, LOG_BACKUP_FOLDER))}.

Choose the ${windows ? 'Windows user' : 'user'} the task runs as. It must be able to read \`${plan.backupFolder}\`${windows ? '' : ': that is `mssql` or a user in the `mssql` group'}. It must also have the AWS CLI with credentials in the target account. As that user, run \`aws sts get-caller-identity\`: its \`Arn\` contains \`:assumed-role/<role>/\` for a role, such as the EC2 instance's, or ends in \`:user/<name>\` for an IAM user's access key. If it has no credentials, create an IAM user for it in the target account with \`aws iam create-user --user-name <name>\` and \`aws iam create-access-key --user-name <name>\`, then, as the task's user, run \`aws configure\` with that key.

Let those credentials use \`${plan.uploadRoleArn}\`, the role that can only add backups to the bucket. Save this policy in a file named \`${UPLOAD_POLICY_FILE}\`:`,
      language: 'json',
      build: () => uploadPolicy(plan),
    },
    {
      intro: `Then, in the same folder, run the command for what the \`Arn\` showed, with \`<role>\` or \`<name>\` replaced, in a terminal with credentials for the target account that are allowed \`iam:PutRolePolicy\` or \`iam:PutUserPolicy\`. For a role:`,
      language: 'bash',
      placeholders: ['<role>'],
      build: () => uploadPolicyCommand(plan, 'role'),
    },
    {
      intro: 'For an IAM user:',
      language: 'bash',
      placeholders: ['<name>'],
      build: () => uploadPolicyCommand(plan, 'user'),
    },
    {
      intro: `As that user, add this profile to \`${windows ? '%USERPROFILE%\\.aws\\config' : '~/.aws/config'}\`, creating the file if it is missing. \`credential_source\` is for the EC2 instance's role. For an IAM user, replace that line with \`source_profile = default\`, or with the profile its access key is in if you chose another:`,
      language: 'ini',
      placeholders: ['credential_source'],
      build: () =>
        [
          `[profile ${plan.uploadProfile}]`,
          `role_arn = ${plan.uploadRoleArn}`,
          'credential_source = Ec2InstanceMetadata',
          `region = ${plan.region}`,
        ].join('\n'),
    },
    ...(windows
      ? windowsUploadBlocks(plan, minutes)
      : linuxUploadBlocks(plan, minutes)),
  ];
}

function windowsUploadBlocks(
  plan: IServerBackupPlan,
  minutes: number,
): ICommandBlock[] {
  const script = windowsUploadScript(plan);
  return [
    {
      intro: `Save these commands in a file named \`${script}\`:`,
      language: 'bat',
      build: buildUploadCommands,
    },
    {
      intro: `Test it: as that user, run \`"${script}"\` in a Command Prompt. There is nothing to upload yet, so it finishes with no output; an error means the credentials or the profile above are not right.

Then, in a Command Prompt run as administrator, schedule it every ${minutes} minutes as that user, with \`<user>\` replaced by \`<domain>\\<name>\`, or \`.\\<name>\` for a local user. It asks for the user's password, which Task Scheduler needs to run the task while nobody is signed in. Task Scheduler skips a run while the last one is still going:`,
      language: 'bat',
      placeholders: ['<user>'],
      build: () =>
        `schtasks /create /tn "${uploadTaskName(plan)}" /tr "\\"${script}\\"" /sc minute /mo ${minutes} /ru "<user>" /rp *`,
    },
  ];
}

function linuxUploadBlocks(
  plan: IServerBackupPlan,
  minutes: number,
): ICommandBlock[] {
  const script = linuxUploadScript(plan);
  return [
    {
      intro: `As that user, save these commands in a file named \`${script}\`:`,
      language: 'sh',
      build: () =>
        [
          '#!/bin/sh',
          'set -e',
          // cron's PATH leaves out /usr/local/bin, where the AWS CLI installs.
          'PATH=/usr/local/bin:/usr/bin:/bin',
          buildUploadCommands(plan),
        ].join('\n'),
    },
    {
      intro: `Then, as that user, make it executable, test it, and run it every ${minutes} minutes from its crontab. There is nothing to upload yet, so the test finishes with no output; an error means the credentials or the profile above are not right. \`flock\` skips a run while the last one is still going:`,
      language: 'bash',
      build: () =>
        [
          `chmod +x ${script}`,
          script,
          `(crontab -l 2>/dev/null; echo '*/${minutes} * * * * flock -n /tmp/${uploadFileName(plan, 'lock')} ${script}') | crontab -`,
        ].join('\n'),
    },
  ];
}

function uploadPolicy(plan: IServerBackupPlan): string {
  return JSON.stringify(
    {
      Version: '2012-10-17',
      Statement: [
        {
          Effect: 'Allow',
          Action: 'sts:AssumeRole',
          Resource: plan.uploadRoleArn,
        },
      ],
    },
    null,
    2,
  );
}

function uploadPolicyCommand(
  plan: IServerBackupPlan,
  principal: 'user' | 'role',
): string {
  return `aws iam put-${principal}-policy ${principalOption(principal)} --policy-name ${plan.uploadProfile} --policy-document file://${UPLOAD_POLICY_FILE}`;
}

/**
 * The choice for the final log backups on a server's disk, the same on each
 * page that has it, with when uploading them yourself can start.
 */
export function finalLogUploadBlock(
  server: IWaveServer,
  when: string,
): ICommandBlock {
  const { plan } = server;
  return {
    intro: `**Upload the final log backups ${when}, or wait for the scheduled upload.** Uploading them yourself shortens the downtime; the scheduled upload runs every ${uploadIntervalMinutes(plan)} minutes. MAT waits for either: **${FINISH_RESTORE_STEP}** gives up on a database only once it has got no further for ${stallMinutes(plan)} minutes. To upload them yourself, on ${escapeMarkdown(server.serverName)}, as the user the upload runs as, run:`,
    language: onWindows(plan) ? 'bat' : 'bash',
    build: () =>
      onWindows(plan)
        ? `"${windowsUploadScript(plan)}"`
        : linuxUploadScript(plan),
  };
}

export function uploadRemovalStep({
  serverName,
  plan,
}: IWaveServer): ICommandBlock[] {
  assertSafePlan(plan);
  const windows = onWindows(plan);
  return [
    {
      intro: `**Remove the scheduled upload** from ${escapeMarkdown(serverName)}, ${windows ? 'in a Command Prompt run as administrator' : 'as the user it runs as'}:`,
      language: windows ? 'bat' : 'bash',
      build: () =>
        (windows
          ? [
              `schtasks /delete /tn "${uploadTaskName(plan)}" /f`,
              `del "${windowsUploadScript(plan)}"`,
            ]
          : [
              `crontab -l | grep -vF '${linuxUploadScript(plan)}' | crontab -`,
              `rm ${linuxUploadScript(plan)}`,
            ]
        ).join('\n'),
    },
    {
      intro: `Remove the \`[profile ${plan.uploadProfile}]\` section from the AWS config of the user the upload ran as. Then remove the policy that let its credentials use the upload role, in a terminal with credentials for the target account that are allowed \`iam:DeleteRolePolicy\` or \`iam:DeleteUserPolicy\`, or delete the IAM user if you created it for the upload. For a role:`,
      language: 'bash',
      placeholders: ['<role>'],
      build: () => uploadPolicyRemovalCommand(plan, 'role'),
    },
    {
      intro: 'For an IAM user:',
      language: 'bash',
      placeholders: ['<name>'],
      build: () => uploadPolicyRemovalCommand(plan, 'user'),
    },
  ];
}

function uploadPolicyRemovalCommand(
  plan: IServerBackupPlan,
  principal: 'user' | 'role',
): string {
  return `aws iam delete-${principal}-policy ${principalOption(principal)} --policy-name ${plan.uploadProfile}`;
}

function principalOption(principal: 'user' | 'role'): string {
  return principal === 'user' ? '--user-name <name>' : '--role-name <role>';
}

function uploadTaskName({ projectName }: IServerBackupPlan): string {
  assertProjectName(projectName, 'the upload task name');
  return `MAT upload ${projectName}`;
}

function windowsUploadScript(plan: IServerBackupPlan): string {
  assertSafePlan(plan);
  return `${plan.backupFolder.replace(/\\+$/, '')}\\${uploadFileName(plan, 'cmd')}`;
}

function linuxUploadScript(plan: IServerBackupPlan): string {
  return `~/${uploadFileName(plan, 'sh')}`;
}

function uploadFileName(
  { projectName }: IServerBackupPlan,
  extension: string,
): string {
  assertProjectName(projectName, 'the upload file name');
  return `mat-upload-${projectName}.${extension}`;
}
