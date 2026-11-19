/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * Drives the real SQL Server execution BPMN through its forks and joins: the
 * servers MAT migrates, those you back up and restore, and those migrated
 * another way run side by side, meet before the applications stop, and meet
 * again before they are switched.
 */
import { describe, it, expect } from 'vitest';
import {
  readDatabaseWorkflow,
  workflowHarness,
} from './workflow-harness.test-support.js';

const WORKFLOW_ID = 'sqlserver-execution-test';

const { orchestrator, waitForItem, proceed, messageOf, finish, inputsTo } =
  workflowHarness({
    workflows: {
      [WORKFLOW_ID]: readDatabaseWorkflow('sqlserver.execution.bpmn'),
    },
  });

async function failAsync(
  instanceId: string,
  receiveElementId: string,
  reason: string,
) {
  const itemId = await waitForItem(instanceId, receiveElementId);
  await orchestrator().raiseError(instanceId, itemId, 'FAILED', reason);
}

/** The entity ids the engine was asked to start a task with. */
const initialisedWith = (task: string) =>
  inputsTo(task).map((input) => input.entityIds);

async function startWave(
  automated: string[],
  manualBackup: string[],
  otherStrategy: string[] = [],
) {
  const { instanceId } = await orchestrator().startWorkflow(
    WORKFLOW_ID,
    '1.0.0',
    {
      migrationId: 'mig-1',
      entities: [...automated, ...manualBackup, ...otherStrategy].map((id) => ({
        id,
      })),
    },
    { name: 'paths test' },
  );
  await proceed(instanceId, 'Activity_ConfigureExecution', {
    nativeBackupEntityIds: [...automated, ...manualBackup],
    automatedEntityIds: automated,
    manualBackupEntityIds: manualBackup,
    otherStrategyEntityIds: otherStrategy,
  });
  await finish(instanceId, 'Activity_CompleteIac');
  await proceed(instanceId, 'Activity_ReviewIac');
  await proceed(instanceId, 'Activity_Deploy');
  if (automated.length + manualBackup.length > 0) {
    await proceed(instanceId, 'Activity_ConnectTarget');
  }
  return instanceId;
}

async function restoreAutomated(instanceId: string) {
  await proceed(instanceId, 'Activity_SetUp');
  await finish(instanceId, 'Activity_CheckDone');
  await finish(instanceId, 'Activity_FullBackupDone');
  await finish(instanceId, 'Activity_RestoreDone');
}

async function migrateAutomatedToCutover(instanceId: string) {
  await restoreAutomated(instanceId);
  await proceed(instanceId, 'Activity_PrepareRdsNative');
  await proceed(instanceId, 'Activity_ReadyToCutOver');
  await finish(instanceId, 'Activity_RestoreLogsDone');
}

async function finishAutomated(instanceId: string) {
  await finish(instanceId, 'Activity_FinalLogBackupDone');
  await finish(instanceId, 'Activity_FinishRestoreDone');
}

async function expectEnded(instanceId: string) {
  await expect
    .poll(
      async () =>
        (await orchestrator().getExecutionInstance(instanceId)).status,
      { timeout: 15_000 },
    )
    .toBe('end');
}

describe('SQL Server execution paths', () => {
  it('runs the servers MAT migrates and those migrated another way side by side, stopping and switching once', async () => {
    const instanceId = await startWave(['sql1'], [], ['sql2']);

    await proceed(instanceId, 'Activity_MigrateToCutover');
    await proceed(instanceId, 'Activity_PrepareRdsOther');
    await migrateAutomatedToCutover(instanceId);
    await proceed(instanceId, 'Activity_StopApplications');
    await proceed(instanceId, 'Activity_FinishMigration');
    await finishAutomated(instanceId);
    await proceed(instanceId, 'Activity_SwitchApplications');
    await proceed(instanceId, 'Activity_CleanUp');
    await expectEnded(instanceId);

    expect(initialisedWith('sqlServerPrepareRds')).toEqual([
      ['sql2'],
      ['sql1'],
    ]);
    expect(initialisedWith('sqlServerConnectToTarget')).toEqual([['sql1']]);
  }, 120_000);

  // Proceeding on Ready to cut over stops Restore logs, so the two callbacks
  // arrive together.
  it('stops the applications when Ready to cut over and Restore logs end at the same moment', async () => {
    const instanceId = await startWave(['sql1'], []);

    await restoreAutomated(instanceId);
    await proceed(instanceId, 'Activity_PrepareRdsNative');
    const readyItemId = await waitForItem(
      instanceId,
      'Activity_ReadyToCutOver',
    );
    await waitForItem(instanceId, 'Activity_RestoreLogsDone');
    await Promise.all([
      orchestrator().invokeItem(instanceId, readyItemId, {}),
      orchestrator().deliverMessage(
        instanceId,
        messageOf('Activity_RestoreLogsDone'),
        {},
      ),
    ]);

    await waitForItem(instanceId, 'Activity_StopApplications');
  }, 120_000);

  it('skips the automated path for a wave migrated entirely another way', async () => {
    const instanceId = await startWave([], [], ['sql2']);

    await proceed(instanceId, 'Activity_MigrateToCutover');
    await proceed(instanceId, 'Activity_PrepareRdsOther');
    await proceed(instanceId, 'Activity_StopApplications');
    await proceed(instanceId, 'Activity_FinishMigration');
    await proceed(instanceId, 'Activity_SwitchApplications');
    await proceed(instanceId, 'Activity_CleanUp');
    await expectEnded(instanceId);

    expect(initialisedWith('sqlServerSetUpServers')).toEqual([]);
    expect(initialisedWith('sqlServerConnectToTarget')).toEqual([]);
  }, 120_000);

  // Each fork leaves flows untaken here, which once made the next step after
  // a restored instance resume from the wrong item.
  it("runs the servers you back up through MAT's steps, with your backups in place of MAT's", async () => {
    const instanceId = await startWave([], ['sql2']);

    await proceed(instanceId, 'Activity_SetUp');
    await finish(instanceId, 'Activity_CheckDone');
    await proceed(instanceId, 'Activity_ManualFullBackup');
    await finish(instanceId, 'Activity_RestoreDone');
    await proceed(instanceId, 'Activity_PrepareRdsNative');
    await proceed(instanceId, 'Activity_ReadyToCutOver');
    await finish(instanceId, 'Activity_RestoreLogsDone');
    await proceed(instanceId, 'Activity_StopApplications');
    await proceed(instanceId, 'Activity_ManualFinalLogBackup');
    await finish(instanceId, 'Activity_FinishRestoreDone');
    await proceed(instanceId, 'Activity_SwitchApplications');
    await proceed(instanceId, 'Activity_CleanUp');
    await expectEnded(instanceId);

    expect(initialisedWith('sqlServerConnectToTarget')).toEqual([['sql2']]);
    expect(initialisedWith('sqlServerRestore')).toEqual([['sql2']]);
    expect(initialisedWith('sqlServerFullBackup')).toEqual([]);
    expect(initialisedWith('sqlServerFinalLogBackup')).toEqual([]);
  }, 120_000);

  it('retries a failed full backup without asking for your backups again, then restores both once', async () => {
    const reason = 'Full backup failed.';
    const instanceId = await startWave(['sql1'], ['sql2']);

    await proceed(instanceId, 'Activity_SetUp');
    await finish(instanceId, 'Activity_CheckDone');
    await failAsync(instanceId, 'Activity_FullBackupDone', reason);
    await proceed(instanceId, 'Activity_RetryFullBackup');
    await finish(instanceId, 'Activity_FullBackupDone');
    await proceed(instanceId, 'Activity_ManualFullBackup');
    await finish(instanceId, 'Activity_RestoreDone');
    await waitForItem(instanceId, 'Activity_PrepareRdsNative');

    expect(inputsTo('sqlServerRetryStep')).toMatchObject([
      { entityIds: ['sql1'], failure: reason, retriedStep: 'fullBackup' },
    ]);
    expect(initialisedWith('sqlServerFullBackup')).toHaveLength(2);
    expect(initialisedWith('sqlServerManualFullBackup')).toHaveLength(1);
    expect(initialisedWith('sqlServerRestore')).toEqual([['sql1', 'sql2']]);
  }, 120_000);

  it('keeps each retry page as it was opened while you go on with the step beside it', async () => {
    const instanceId = await startWave(['sql1'], ['sql2']);

    await proceed(instanceId, 'Activity_SetUp');
    await finish(instanceId, 'Activity_CheckDone');
    await failAsync(
      instanceId,
      'Activity_FullBackupDone',
      'Full backup failed.',
    );
    await proceed(instanceId, 'Activity_ManualFullBackup');
    await proceed(instanceId, 'Activity_RetryFullBackup');
    await finish(instanceId, 'Activity_FullBackupDone');
    await finish(instanceId, 'Activity_RestoreDone');
    await failAsync(
      instanceId,
      'Activity_RestoreLogsDone',
      'Log restore failed.',
    );
    await proceed(instanceId, 'Activity_PrepareRdsNative');
    await proceed(instanceId, 'Activity_ReadyToCutOver');
    await proceed(instanceId, 'Activity_RetryRestoreLogs');
    await finish(instanceId, 'Activity_RestoreLogsDone');
    await proceed(instanceId, 'Activity_StopApplications');
    await failAsync(
      instanceId,
      'Activity_FinalLogBackupDone',
      'Final log backup failed.',
    );
    await proceed(instanceId, 'Activity_ManualFinalLogBackup');
    await proceed(instanceId, 'Activity_RetryFinalLogBackup');
    await finishAutomated(instanceId);
    await waitForItem(instanceId, 'Activity_SwitchApplications');

    expect(inputsTo('sqlServerRetryStep')).toMatchObject([
      { retriedStep: 'fullBackup', failure: 'Full backup failed.' },
      { retriedStep: 'restoreLogs', failure: 'Log restore failed.' },
      { retriedStep: 'finalLogBackup', failure: 'Final log backup failed.' },
    ]);
  }, 120_000);

  it('returns a failed check to the setup step with its reason, then checks again', async () => {
    const reason = "sql1: MAT's login is missing.";
    const instanceId = await startWave(['sql1'], []);

    await proceed(instanceId, 'Activity_SetUp');
    await failAsync(instanceId, 'Activity_CheckDone', reason);
    await proceed(instanceId, 'Activity_SetUp');
    await finish(instanceId, 'Activity_CheckDone');
    await waitForItem(instanceId, 'Activity_FullBackupDone');

    expect(
      inputsTo('sqlServerSetUpServers').map((input) => input.failure),
    ).toEqual(['', reason]);
    expect(initialisedWith('sqlServerConnectToTarget')).toEqual([['sql1']]);
  }, 120_000);
});
