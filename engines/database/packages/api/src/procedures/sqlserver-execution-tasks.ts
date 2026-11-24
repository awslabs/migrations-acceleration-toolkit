/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { makeUserTask } from './execution-user-tasks.js';
import {
  loadWave,
  wavePaths,
  type IWave,
  type IWavePaths,
} from './sqlserver-guidance-wave.js';
import {
  checkPeeringCommands,
  noPeeringCommandsNote,
} from './sqlserver-peering-guidance.js';
import { renderWaveSections } from './sqlserver-guidance-sections.js';
import {
  applicationsAccessItem,
  clientVpnCertificateItem,
  clientVpnCertificateRemoval,
  deployedStacksSection,
  deployServerSection,
  matNetworkPathsSection,
  ROLLBACK_DEPLOYMENT_INTRO,
  rollbackDeploymentSection,
} from './sqlserver-deploy-guidance.js';
import {
  CONNECT_STEP,
  connectCredentialsItems,
  connectServerSection,
  undoConnectionSection,
} from './sqlserver-connect-guidance.js';
import {
  setUpSharedSections,
  setUpServerSection,
} from './sqlserver-set-up-guidance.js';
import {
  finalLogUploadSection,
  manualFinalLogBackupSection,
  manualFullBackupSection,
} from './sqlserver-backup-guidance.js';
import {
  otherStrategyFinishSection,
  otherStrategyToCutoverSection,
} from './sqlserver-other-strategy-guidance.js';
import {
  prepareRdsSection,
  readyToCutOverLine,
  rollbackSection,
  STOP_APPLICATIONS_INTRO,
  stopApplicationsSection,
  switchApplicationsIntro,
  switchApplicationsSection,
} from './sqlserver-cutover-guidance.js';
import {
  cleanUpSection,
  leftUntilCleanUp,
  whatStaysInAws,
} from './sqlserver-clean-up-guidance.js';
import {
  CLEAN_UP_FALLBACK,
  CONNECT_FALLBACK,
  DEPLOY_FALLBACK,
  MANUAL_FINAL_LOG_BACKUP_FALLBACK,
  MANUAL_FULL_BACKUP_FALLBACK,
  OTHER_FINISH_FALLBACK,
  OTHER_TO_CUTOVER_FALLBACK,
  PREPARE_RDS_FALLBACK,
  READY_FALLBACK,
  ROLLBACK_FALLBACK,
  SET_UP_FALLBACK,
  STOP_FALLBACK,
  SWITCH_FALLBACK,
} from './sqlserver-guidance-fallbacks.js';
import type { IExecutionUserTaskState } from '../schema/execution-tasks.js';
import type { IRosterEntity } from '../schema/wave-roster.js';
import {
  makeExecutionAsyncTask,
  type IExecutionAsyncTaskOptions,
} from './execution-async-tasks.js';
import { runServerChecks } from '../execution-runtime/check-servers.js';
import { runFinishRestore } from '../execution-runtime/finish-restore.js';
import {
  onNativePath,
  retryStepFor,
  SQLSERVER_EXECUTION_ROUTE,
} from '../execution-runtime/sqlserver-execution-route.js';
import { SQLSERVER_STEPS } from '../execution-runtime/sqlserver-steps.js';
import { clearWaveProgress } from '../execution-runtime/sqlserver-wave-progress.js';
import {
  clearLogRestores,
  restoreLogsUntilStopped,
  stopRestoringLogs,
} from '../execution-runtime/log-restore-loop.js';
import {
  runFullBackup,
  runFinalLogBackup,
} from '../execution-runtime/native-backup.js';
import { runFullRestore } from '../execution-runtime/native-restore.js';
import { saveBackupRequest } from '../execution-runtime/backup-request-store.js';
import type { ServerBackups } from '../execution-runtime/server-backup-files.js';
import { readWaveRoster } from '../execution-runtime/wave-roster-store.js';
import { userStepApplies } from '../execution-runtime/execution-route.js';
import { sanitizeProjectName } from './generate-iac.js';
import {
  asyncStepFindings,
  logRestoreStatus,
  logRestoresStoppedNote,
  readRosterOf,
  waveProgressStatus,
} from './sqlserver-execution-status.js';
import {
  FINISH_RESTORE_STEP,
  MANUAL_FINAL_LOG_BACKUP_STEP,
  PREPARE_RDS_STEP,
  READY_STEP,
  RETRY_FULL_BACKUP_STEP,
  REVIEW_IAC_STEP,
  SET_UP_STEP,
  STOP_STEP,
  SWITCH_STEP,
} from './sqlserver-step-titles.js';
import { END_OF_SECTIONS } from '../utils/markdown.js';

const ON_SQLSERVER_ROUTE = { route: SQLSERVER_EXECUTION_ROUTE };

/** MAT's steps on each server. A retry runs only on the servers that failed. */
const SERVER_STEP: IExecutionAsyncTaskOptions = {
  ...ON_SQLSERVER_ROUTE,
  units: 'servers',
  concurrency: 4,
  resumeAfterRestart: true,
};

/** A wave's restore starts its log restores afresh, and its page with no server's last run. */
async function startRestoreAfresh(
  migrationId: string,
  waveId: string | undefined,
): Promise<void> {
  await clearLogRestores(migrationId, waveId);
  await clearWaveProgress(migrationId, waveId, 'full-restore');
}

/** For a step that checks what is there and skips what is done: it runs on every server each time. */
const EVERY_SERVER_STEP: IExecutionAsyncTaskOptions = {
  ...SERVER_STEP,
  rerunsSucceeded: true,
};

function whatFollowsDeploy({
  matBacksUp,
  youBackUp,
  youMigrateAnotherWay,
}: IWavePaths): string {
  const native = matBacksUp || youBackUp;
  if (native && youMigrateAnotherWay) {
    return `You then connect MAT to the target VPCs of the servers migrated by native backup and restore, on ${CONNECT_STEP}, and migrate the others another way.`;
  }
  if (native) {
    return `You then connect MAT to each server's target VPC, on ${CONNECT_STEP}.`;
  }
  if (youMigrateAnotherWay) {
    return 'You then migrate the servers another way, up to the cutover.';
  }
  return 'You then stop the applications.';
}

export async function sqlServerDeployInfrastructureGuidance(
  state: Pick<IExecutionUserTaskState, 'migrationId' | 'waveId' | 'entityIds'>,
): Promise<string> {
  const wave = await loadWave(state);
  return `**Your step**, for every server in the wave: deploy its infrastructure, before the maintenance window. \`<IaC folder>\` below is the folder you downloaded the IaC to from **${REVIEW_IAC_STEP}**.

## Before you start

- Credentials in your terminal for the target account that can deploy CDK stacks: they create IAM roles and users, a VPC, the database and an S3 bucket. \`aws sts get-caller-identity\` shows which account they are for.
- Node.js 18 or newer. Each project brings its own AWS CDK. \`cdk bootstrap\` is only needed once per account and region.
${applicationsAccessItem()}${clientVpnCertificateItem(wave)}
## Deploy each server

${renderWaveSections(wave, deployServerSection, DEPLOY_FALLBACK)}
## Roll back the deployment

${ROLLBACK_DEPLOYMENT_INTRO}

${renderWaveSections(wave, rollbackDeploymentSection, ROLLBACK_FALLBACK)}
${END_OF_SECTIONS}
Click **Proceed** once every server is deployed. ${whatFollowsDeploy(wavePaths(wave))}

## Appendix

${deployedStacksSection(wave)}

${matNetworkPathsSection(wave)}`;
}

/**
 * Asks for the errors to be fixed first while the page shows them above its
 * guidance, which it does until the task is completed.
 */
function afterFailure(
  state: IExecutionUserTaskState | undefined,
  next: string,
  otherwise = '',
): string {
  return state?.status === 'pending' && state.failure
    ? `Fix the errors above, then ${next}`
    : otherwise;
}

function peeringProblemParagraph(wave: IWave): string {
  const problem = checkPeeringCommands(wave);
  return problem ? `${noPeeringCommandsNote(problem)}\n` : '';
}

/** A page's sections, each ending in a newline, a blank line apart, with the empty ones left out. */
function pageSections(...sections: string[]): string {
  return sections.filter(Boolean).join('\n');
}

/** The async steps' lead, with or without the final log upload commands below it. */
function matStepLead(work: string, uploads?: string): string {
  return uploads
    ? `**MAT's step**, with an upload for you below: ${work}`
    : `**MAT's step.** Nothing to do here: ${work}`;
}

export const sqlServerConnectToTarget = makeUserTask(
  SQLSERVER_STEPS.connectToTarget,
  async (state) => {
    const wave = await loadWave(state, { withMatVpc: true });
    return `**Your step**, for the servers migrated by native backup and restore, before the maintenance window: let MAT reach each server's database in its target VPC.

## Before you start

${connectCredentialsItems(wave)}
## Connect each server

${renderWaveSections(wave, connectServerSection, CONNECT_FALLBACK)}
${undoConnectionSection(wave)}${END_OF_SECTIONS}
Click **Proceed** once MAT can reach every server's database. You then set up the servers, on **Set up the servers**.
`;
  },
  ON_SQLSERVER_ROUTE,
);

export const sqlServerSetUpServers = makeUserTask(
  SQLSERVER_STEPS.setUpServers,
  async (state) => {
    const wave = await loadWave(state, {
      userStep: SQLSERVER_STEPS.setUpServers,
    });
    return `${afterFailure(state, 'click **Proceed** to check the servers again.\n\n')}**Your step**, for the servers migrated by native backup and restore, before the maintenance window. The applications keep running, except where a step restarts SQL Server.

${setUpSharedSections(wave)}
## Set up each server

${renderWaveSections(wave, setUpServerSection, SET_UP_FALLBACK)}
${END_OF_SECTIONS}
Click **Proceed** once every server is set up. MAT then checks each RDS target, and each source it backs up; if anything is missing, you come back here with what to fix.
`;
  },
  ON_SQLSERVER_ROUTE,
);

export const sqlServerCheckServers = makeExecutionAsyncTask(
  SQLSERVER_STEPS.checkServers,
  runServerChecks,
  async (
    state,
  ) => `${matStepLead('MAT checks each RDS target, and each source it backs up through its login, before anything is backed up.')}

If a check fails, the workflow returns to **${SET_UP_STEP}** with what to fix on which server.

${await asyncStepFindings(state)}`,
  EVERY_SERVER_STEP,
);

export const sqlServerFullBackup = makeExecutionAsyncTask(
  SQLSERVER_STEPS.fullBackup,
  runFullBackup,
  async (
    state,
  ) => `${matStepLead('MAT starts its log backup job on each source, then takes a full backup of each migration database while the applications keep running.')}

If it fails, **${RETRY_FULL_BACKUP_STEP}** says why, and runs it again once you have fixed it.

${await asyncStepFindings(state)}`,
  SERVER_STEP,
);

export const sqlServerRestore = makeExecutionAsyncTask(
  SQLSERVER_STEPS.restore,
  runFullRestore,
  async (
    state,
  ) => `${matStepLead('MAT restores each full backup into RDS and leaves the database restoring, ready for its log backups.')}

${await waveProgressStatus('full-restore', state)}
${await asyncStepFindings(state)}`,
  { ...EVERY_SERVER_STEP, beforeEachRun: startRestoreAfresh },
);

export const sqlServerRestoreLogs = makeExecutionAsyncTask(
  SQLSERVER_STEPS.restoreLogs,
  restoreLogsUntilStopped,
  async (
    state,
  ) => `${matStepLead('MAT restores each new log backup into RDS as it reaches S3, until you cut over.')}

Meanwhile, **${PREPARE_RDS_STEP}** and then **${READY_STEP}** wait for you on the task board, in its **Requires action** column.

MAT has to keep running for this. If it stops, the logs wait in S3 and MAT catches up when it starts again.

${await logRestoreStatus(state)}
${await asyncStepFindings(state)}`,
  { ...EVERY_SERVER_STEP, runsUntilStopped: true },
);

/** A server still on the wave, this page's or another's, is one `matches` picks out; none is when the roster cannot be read. */
async function waveHasServer(
  state: IExecutionUserTaskState | undefined,
  matches: (entity: IRosterEntity) => boolean,
): Promise<boolean> {
  if (!state) return false;
  const roster = await readRosterOf(state);
  return Object.values(roster?.entities ?? {}).some(
    (entity) => entity.state !== 'excluded' && matches(entity),
  );
}

/** Migrated another way, and not through Prepare RDS for the applications yet. */
function migratedAnotherWayAndUnprepared(entity: IRosterEntity): boolean {
  return (
    !onNativePath(entity) &&
    entity.steps[SQLSERVER_STEPS.prepareRds]?.status !== 'succeeded'
  );
}

/** The workflow gives each of these pages either the native servers or the others. */
function whatFollowsPrepareRds(
  { matBacksUp, youBackUp }: IWavePaths,
  stopWaitsForCutOver: boolean,
): string {
  if (matBacksUp || youBackUp) {
    return `You then choose when to cut over, on **${READY_STEP}**. MAT keeps restoring each new log backup until you proceed there.`;
  }
  const wait = stopWaitsForCutOver
    ? ` **${STOP_STEP}** waits for the servers migrated by native backup and restore to proceed on **${READY_STEP}**, unless they already have.`
    : '';
  return `You then stop the applications, on **${STOP_STEP}**, which starts the maintenance window.${wait}`;
}

export const sqlServerPrepareRds = makeUserTask(
  SQLSERVER_STEPS.prepareRds,
  async (state) => {
    const wave = await loadWave(state);
    const paths = wavePaths(wave);
    const restoringLogs = paths.matBacksUp || paths.youBackUp;
    return `**Your step**, for each server below, before the maintenance window: get its database in AWS ready for the applications. The applications keep running.${restoringLogs ? ' Meanwhile, MAT keeps restoring each new log backup of the servers it restores into RDS.' : ''}

${renderWaveSections(wave, prepareRdsSection, PREPARE_RDS_FALLBACK)}
${END_OF_SECTIONS}
Click **Proceed** once each server's database in AWS has the logins, jobs, linked servers and Database Mail its applications need. ${whatFollowsPrepareRds(paths, await waveHasServer(state, onNativePath))}
`;
  },
  ON_SQLSERVER_ROUTE,
);

export const sqlServerReadyToCutOver = makeUserTask(
  SQLSERVER_STEPS.readyToCutOver,
  async (state) => {
    const wave = await loadWave(state);
    return `**Your step**, right before the maintenance window. Until you proceed, MAT restores each new log backup of these databases into RDS as it reaches S3:

${renderWaveSections(wave, readyToCutOverLine, READY_FALLBACK)}

${await logRestoresStoppedNote(state)}${await logRestoreStatus(state)}
${END_OF_SECTIONS}
Click **Proceed** right before you stop the applications: MAT stops restoring logs here, and restores every later log backup during the downtime. You then stop the applications, on **${STOP_STEP}**.${(await waveHasServer(state, migratedAnotherWayAndUnprepared)) ? ` **${STOP_STEP}** opens only once the servers you migrate another way have proceeded on **${PREPARE_RDS_STEP}**, so wait for them: proceeding here sooner only stops the log restores early, and lengthens the downtime.` : ''}
`;
  },
  {
    ...ON_SQLSERVER_ROUTE,
    onProceed: ({ migrationId, waveId }) =>
      stopRestoringLogs(migrationId, waveId),
  },
);

type SqlServerStepKey = keyof typeof SQLSERVER_STEPS;

/** What running a failed step again does, including to the databases it already got through. */
const RERUNS: Partial<Record<SqlServerStepKey, string>> = {
  fullBackup:
    'MAT takes the full backups again on the servers whose backup failed, of every database on them. The other servers keep the backups they took.',
  restore:
    'MAT restores the databases that are not restoring on RDS yet, and skips those that are.',
  restoreLogs: `MAT restores the log backups again on every server, carrying on for each database from the last one it restored. If you have already proceeded on **${READY_STEP}**, it ends at once instead, and **${FINISH_RESTORE_STEP}** restores them.`,
  finalLogBackup:
    'MAT takes the final log backups again on the servers where they failed, of every database on them, including those it already took. Each follows on from the one before, and MAT restores up to the last.',
  finishRestore:
    'MAT restores what each database is still missing, up to its final log backup, and brings it online. It skips the databases already online after their final log backup.',
};

/** The key in SQLSERVER_STEPS of the step a retry task runs again. */
function retriedStepOf(
  state: IExecutionUserTaskState | undefined,
): SqlServerStepKey | undefined {
  const retriedStep = state?.retriedStep;
  return retriedStep !== undefined && Object.hasOwn(RERUNS, retriedStep)
    ? (retriedStep as SqlServerStepKey)
    : undefined;
}

export const sqlServerRetryStep = makeUserTask(
  SQLSERVER_STEPS.retryStep,
  async (state) => {
    const retriedStep = retriedStepOf(state);
    return `**Your step.** ${afterFailure(state, 'click', 'Click')} **Proceed** to try again: ${retriedStep ? RERUNS[retriedStep] : 'MAT runs the step again.'}
`;
  },
  {
    ...ON_SQLSERVER_ROUTE,
    // The servers the step failed for decide whether to retry it or exclude
    // them; the others go on.
    userStepOf: (state) => {
      const retriedStep = retriedStepOf(state);
      return retriedStep && retryStepFor(SQLSERVER_STEPS[retriedStep]);
    },
  },
);

/**
 * Notes when the page asked for the backups of the servers it is for, so that
 * one in S3 from before then is taken for an earlier run's. A server whose
 * restore finished is not asked, and keeps the backups it was restored from.
 */
async function askForBackups(
  { migrationId, waveId, entityIds = [] }: IExecutionUserTaskState,
  userStep: string,
  backups: ServerBackups,
): Promise<void> {
  const requestedAt = new Date();
  const roster = await readWaveRoster(migrationId, waveId);
  const asked = entityIds.filter((dbIdentifier) => {
    const entity = roster?.entities[dbIdentifier];
    return (
      entity !== undefined &&
      userStepApplies(entity, userStep, SQLSERVER_EXECUTION_ROUTE).applies
    );
  });
  for (const dbIdentifier of asked) {
    await saveBackupRequest(
      migrationId,
      sanitizeProjectName(dbIdentifier),
      backups,
      requestedAt,
    );
  }
}

export const sqlServerManualFullBackup = makeUserTask(
  SQLSERVER_STEPS.manualFullBackup,
  async (
    state,
  ) => `**Your step**, for the servers you back up yourself. The applications keep running.

${renderWaveSections(await loadWave(state, { userStep: SQLSERVER_STEPS.manualFullBackup }), manualFullBackupSection, MANUAL_FULL_BACKUP_FALLBACK)}
${END_OF_SECTIONS}
Click **Proceed** once every full backup has finished. MAT then restores them into RDS, once every file is in S3.
`,
  {
    ...ON_SQLSERVER_ROUTE,
    onInit: (state) =>
      askForBackups(state, SQLSERVER_STEPS.manualFullBackup, 'full-backups'),
  },
);

export const sqlServerMigrateToCutover = makeUserTask(
  SQLSERVER_STEPS.migrateToCutover,
  async (state) => {
    const wave = await loadWave(state);
    return `**Your step**, for the servers you migrate another way: MAT has no commands for their strategies. The applications keep running.

${renderWaveSections(wave, otherStrategyToCutoverSection, OTHER_TO_CUTOVER_FALLBACK)}
${END_OF_SECTIONS}
Click **Proceed** once their databases are up to the cutover. You then get their databases in AWS ready for the applications, on **${PREPARE_RDS_STEP}**.
`;
  },
  ON_SQLSERVER_ROUTE,
);

export const sqlServerStopApplications = makeUserTask(
  SQLSERVER_STEPS.stopApplications,
  async (state) => {
    const wave = await loadWave(state);
    const { matBacksUp, youBackUp, youMigrateAnotherWay } = wavePaths(wave);
    const next = [
      ...(matBacksUp
        ? [
            'MAT then takes the final log backups of the servers it backs up. It stops on a database while a transaction that wrote to it is open, or if its check, once they are all taken, finds a write since its final log backup started. A write after that check is not caught.',
          ]
        : []),
      ...(youBackUp
        ? [
            `You take those of the servers you back up, on **${MANUAL_FINAL_LOG_BACKUP_STEP}**.`,
          ]
        : []),
      ...(youMigrateAnotherWay
        ? [
            'For the servers you migrate another way, you then copy their last changes.',
          ]
        : []),
    ];
    return `**Your step**, for every server in the wave. The maintenance window starts here: from now until you switch the applications over, nothing should write to these databases.

${matBacksUp || youBackUp ? `${STOP_APPLICATIONS_INTRO}\n\n` : ''}${renderWaveSections(wave, stopApplicationsSection, STOP_FALLBACK)}
${END_OF_SECTIONS}
Click **Proceed** once nothing can write to the source databases. ${next.join(' ')}
`;
  },
  ON_SQLSERVER_ROUTE,
);

export const sqlServerFinalLogBackup = makeExecutionAsyncTask(
  SQLSERVER_STEPS.finalLogBackup,
  runFinalLogBackup,
  async (state) => {
    const uploads = finalLogUploadSection(
      await loadWave(state),
      'once this step has finished',
    );
    return pageSections(
      `${matStepLead("MAT removes its log backup job and takes each database's final log backup.", uploads)}\n`,
      uploads,
      await asyncStepFindings(state),
    );
  },
  SERVER_STEP,
);

export const sqlServerFinishRestore = makeExecutionAsyncTask(
  SQLSERVER_STEPS.finishRestore,
  runFinishRestore,
  async (state) => {
    const uploads = finalLogUploadSection(await loadWave(state), 'now');
    return pageSections(
      `${matStepLead("MAT restores each database's remaining log backups, up to the end of its final one, then brings it online.", uploads)}\n`,
      uploads,
      await waveProgressStatus('finish-restore', state),
      await asyncStepFindings(state),
    );
  },
  {
    ...EVERY_SERVER_STEP,
    beforeEachRun: (migrationId, waveId) =>
      clearWaveProgress(migrationId, waveId, 'finish-restore'),
  },
);

export const sqlServerManualFinalLogBackup = makeUserTask(
  SQLSERVER_STEPS.manualFinalLogBackup,
  async (
    state,
  ) => `**Your step**, for the servers you back up yourself, now that the applications have stopped.

${renderWaveSections(await loadWave(state, { userStep: SQLSERVER_STEPS.manualFinalLogBackup }), manualFinalLogBackupSection, MANUAL_FINAL_LOG_BACKUP_FALLBACK)}
${END_OF_SECTIONS}
Click **Proceed** once the final log backups are taken. MAT then restores each database up to its final log backup, once it reaches S3, and brings it online.
`,
  {
    ...ON_SQLSERVER_ROUTE,
    onInit: (state) =>
      askForBackups(
        state,
        SQLSERVER_STEPS.manualFinalLogBackup,
        'final-log-backups',
      ),
  },
);

export const sqlServerFinishMigration = makeUserTask(
  SQLSERVER_STEPS.finishMigration,
  async (state) => `**Your step**, for the servers you migrate another way.

${renderWaveSections(await loadWave(state), otherStrategyFinishSection, OTHER_FINISH_FALLBACK)}
${END_OF_SECTIONS}
Click **Proceed** once every database is online. You then switch the applications.
`,
  ON_SQLSERVER_ROUTE,
);

export const sqlServerSwitchApplications = makeUserTask(
  SQLSERVER_STEPS.switchApplications,
  async (state) => {
    const wave = await loadWave(state);
    return `**Your step**, for every server in the wave: point the applications at their databases in AWS. **This ends the maintenance window.**

${switchApplicationsIntro(wave.servers)}

${renderWaveSections(wave, switchApplicationsSection, SWITCH_FALLBACK)}
${rollbackSection(wavePaths(wave))}
${END_OF_SECTIONS}
Click **Proceed** once the applications are running against their new databases. You then clean up, once you no longer need to roll back to the source servers.
`;
  },
  ON_SQLSERVER_ROUTE,
);

export const sqlServerCleanUp = makeUserTask(
  SQLSERVER_STEPS.cleanUp,
  async (state) => {
    const wave = await loadWave(state, {
      withExcluded: true,
      withMatVpc: true,
    });
    return pageSections(
      `**Your step**, once you no longer need to roll back to the source servers, as **${SWITCH_STEP}** describes. Until then, leave everything as it is, but agree how long you keep the rollback and clean up as soon as it ends. Until you do:

${leftUntilCleanUp(wave)}
`,
      peeringProblemParagraph(wave),
      renderWaveSections(wave, cleanUpSection, CLEAN_UP_FALLBACK),
      clientVpnCertificateRemoval(wave),
      `## What stays in AWS

${whatStaysInAws(wave)}
${END_OF_SECTIONS}
Click **Proceed** when you are done. This completes the wave.
`,
    );
  },
  ON_SQLSERVER_ROUTE,
);
