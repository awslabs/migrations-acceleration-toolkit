/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { describe, it, expect } from 'vitest';
import type { IInventoryRecord } from '../schema/inventory.js';
import type { IRosterEntity } from '../schema/wave-roster.js';
import { SQLSERVER_NATIVE_BACKUP_RESTORE } from '../assessment-workflows/types.js';
import {
  retryStepFor,
  SQLSERVER_EXECUTION_ROUTE,
} from './sqlserver-execution-route.js';
import { selectForStep, userStepApplies } from './execution-route.js';
import { rosterEntity } from './wave-roster-store.test-support.js';

const ROUTE = SQLSERVER_EXECUTION_ROUTE;
const CHECKED = ['sql-server-check-servers'];
const RESTORED = [...CHECKED, 'sql-server-restore'];
const FINAL_LOG_TAKEN = [
  ...CHECKED,
  'sql-server-full-backup',
  'sql-server-restore',
  'sql-server-restore-logs',
  'sql-server-final-log-backup',
];

/** The mode and path of a server migrated by native backup and restore. */
function native(mode: IRosterEntity['mode']) {
  const record = {
    recMigrationStrategy: SQLSERVER_NATIVE_BACKUP_RESTORE,
  } as IInventoryRecord;
  return { mode, path: ROUTE.pathOf(record, mode) };
}

const failed = (step: string) => ({
  [step]: { status: 'failed' as const, attempts: 1 },
});

describe('the SQL Server route', () => {
  it('restores a server whose backups you take without a full backup of its own', () => {
    const restore = (mode: IRosterEntity['mode']) =>
      selectForStep(
        rosterEntity('sql1', { ...native(mode), succeeded: CHECKED }),
        'sql-server-restore',
        { route: ROUTE },
      );

    expect(restore('dba')).toEqual({ action: 'run' });
    expect(restore('hybrid')).toEqual({
      action: 'blocked',
      blockedBy: 'sql-server-full-backup',
    });
  });

  it('asks a retry page only about the servers the step failed for, not those it stopped', () => {
    const asks = (entity: IRosterEntity) =>
      userStepApplies(
        entity,
        'sql-server-retry-step',
        ROUTE,
        retryStepFor('sql-server-restore-logs'),
      );

    expect(
      asks(
        rosterEntity('sql1', {
          ...native('dba'),
          succeeded: RESTORED,
          steps: failed('sql-server-restore-logs'),
        }),
      ),
    ).toMatchObject({
      applies: true,
      retrying: { step: 'sql-server-restore-logs' },
    });
    expect(
      asks(
        rosterEntity('sql2', {
          ...native('dba'),
          succeeded: RESTORED,
          steps: {
            'sql-server-restore-logs': { status: 'pending', attempts: 1 },
          },
        }),
      ),
    ).toEqual({ applies: false, reason: 'not-due' });
  });

  it('asks Prepare RDS for the applications about every server, on each path', () => {
    for (const path of ['mat-backs-up', 'you-back-up', 'other']) {
      expect(
        userStepApplies(
          rosterEntity('sql1', { path }),
          'sql-server-prepare-rds',
          ROUTE,
        ),
        path,
      ).toEqual({ applies: true });
    }
  });

  it('takes the final log backup again on a continue, unless the restore finished', () => {
    const redone = (entity: IRosterEntity) => ROUTE.redoneOnContinue?.(entity);

    expect(
      redone(
        rosterEntity('sql1', {
          succeeded: FINAL_LOG_TAKEN,
          steps: failed('sql-server-finish-restore'),
        }),
      ),
    ).toEqual(['sql-server-final-log-backup', 'sql-server-finish-restore']);
    expect(
      redone(
        rosterEntity('sql1', {
          succeeded: [...FINAL_LOG_TAKEN, 'sql-server-finish-restore'],
        }),
      ),
    ).toEqual([]);
  });

  it('says what a server leaves behind: its databases on RDS, and its log backup job until the final log', () => {
    const { syncRunning, targetLoaded } = ROUTE;
    const backedUp = [...CHECKED, 'sql-server-full-backup'];
    const yoursBackedUp = [...CHECKED, 'sql-server-manual-full-backup'];

    expect(syncRunning(rosterEntity('sql1', { succeeded: backedUp }))).toBe(
      true,
    );
    expect(targetLoaded(rosterEntity('sql1', { succeeded: backedUp }))).toBe(
      false,
    );
    expect(
      targetLoaded(
        rosterEntity('sql1', {
          succeeded: backedUp,
          steps: failed('sql-server-restore'),
        }),
      ),
    ).toBe(true);
    for (const status of ['running', 'pending'] as const) {
      expect(
        targetLoaded(
          rosterEntity('sql1', {
            succeeded: backedUp,
            steps: { 'sql-server-restore': { status, attempts: 1 } },
          }),
        ),
      ).toBe(true);
    }
    expect(
      targetLoaded(
        rosterEntity('sql1', {
          succeeded: backedUp,
          steps: {
            'sql-server-restore': {
              status: 'succeeded',
              attempts: 1,
              output: {
                dbIdentifier: 'sql1',
                databases: [{ databaseName: 'Sales', outcome: 'restored' }],
              },
            },
          },
        }),
      ),
    ).toBe(true);
    expect(
      syncRunning(rosterEntity('sql1', { succeeded: FINAL_LOG_TAKEN })),
    ).toBe(false);
    expect(
      syncRunning(rosterEntity('sql1', { succeeded: yoursBackedUp })),
    ).toBe(true);
    expect(
      syncRunning(
        rosterEntity('sql1', {
          succeeded: [...yoursBackedUp, 'sql-server-manual-final-log-backup'],
        }),
      ),
    ).toBe(false);
  });

  it("sees MAT's log backup job on a server you back up after a continued run has forgotten your backups", () => {
    const continued = (succeeded: string[]) =>
      ROUTE.syncRunning(rosterEntity('sql1', { ...native('dba'), succeeded }));

    expect(continued(RESTORED)).toBe(true);
    expect(
      continued([
        ...RESTORED,
        'sql-server-restore-logs',
        'sql-server-finish-restore',
      ]),
    ).toBe(false);
  });
});
