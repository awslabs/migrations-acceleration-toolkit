/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { describe, it, expect } from 'vitest';
import {
  buildFinalLogBackupSql,
  buildLogBackupJobSql,
  buildManualFinalLogBackupSql,
  buildRemoveLogBackupJobSql,
  buildWriteAfterFinalLogSql,
  logBackupJobName,
  memoryOptimizedFilegroupsSql,
  openWritersSql,
  otherSessionsSql,
} from './log-backup-tsql-templates.js';
import { FINAL_LOG_BACKUP_SUFFIX } from './native-backup-layout.js';
import type { IServerBackupPlan } from './native-backup-plan.js';
import {
  BACKUP_PLAN as plan,
  S3_BACKUP_PLAN as s3Plan,
  S3_ENDPOINT as endpoint,
} from './native-backup-plan.test-support.js';

/** What the log backup job's step for the database runs. */
function logBackupStep(jobPlan: IServerBackupPlan, databaseName: string) {
  const step = buildLogBackupJobSql(jobPlan)
    .split('\n')
    .find((line) => line.includes(`@step_name = N'${databaseName}'`));
  return (/@command = N'(.*)';$/.exec(step ?? '')?.[1] ?? '').replaceAll(
    "''",
    "'",
  );
}

describe('log backups', () => {
  it('gives each database a step of its own, so one failing does not stop the others, and fails the job at the end', () => {
    const steps = buildLogBackupJobSql({
      ...plan,
      databaseNames: ['Sales', 'Hr'],
    })
      .split('\n')
      .filter((line) => line.includes('sp_add_jobstep'))
      .map((line) => [
        line.match(/@step_name = N'([^']*)'/)?.[1],
        line.match(/@on_fail_action = (\d)/)?.[1],
      ]);

    // On failure, 3 goes on to the next step and 2 fails the job.
    expect(steps.slice(0, 2)).toEqual([
      ['Sales', '3'],
      ['Hr', '3'],
    ]);
    expect(steps.at(-1)?.[1]).toBe('2');
  });

  it('replaces a job of the same name', () => {
    const sql = buildLogBackupJobSql(plan);

    expect(sql.indexOf('sp_delete_job')).toBeGreaterThan(-1);
    expect(sql.indexOf('sp_delete_job')).toBeLessThan(
      sql.indexOf('sp_add_job @'),
    );
  });

  // MAT deletes the job before the final log backups; a run still waiting must not follow them.
  it('backs up a log only once its chain has started, and only while the job exists', () => {
    const sql = logBackupStep(plan, 'Sales');
    const backup = sql.indexOf('BACKUP LOG');

    expect(sql.lastIndexOf(') IS NOT NULL BEGIN', backup)).toBeGreaterThan(-1);
    expect(sql.lastIndexOf('sysjobs_view', backup)).toBeGreaterThan(-1);
    expect(sql).not.toContain(FINAL_LOG_BACKUP_SUFFIX);
  });

  it('takes the final log backup without the job, and names it final', () => {
    const sql = buildFinalLogBackupSql(plan, 'Sales');

    expect(sql).not.toContain('sysjobs_view');
    expect(sql).toContain(`${FINAL_LOG_BACKUP_SUFFIX}.trn'`);
  });

  it("fails your final log backup of a database whose log chain has not started, where the job's step skips it", () => {
    const withoutLogChain = (sql: string) =>
      sql.slice(sql.lastIndexOf(' END ELSE '));

    expect(withoutLogChain(buildManualFinalLogBackupSql(plan))).toMatch(
      /^ END ELSE THROW /,
    );
    expect(withoutLogChain(logBackupStep(plan, 'Sales'))).toMatch(
      /^ END ELSE PRINT /,
    );
  });

  // Neither write check sees a write to a memory-optimized table.
  it("refuses your final log backup of a database with memory-optimized tables while other sessions are connected, as it refuses MAT's", () => {
    // From the count of other sessions to the refusal it throws, string
    // literals and all.
    const connectedRefusal = (sql: string) =>
      /DECLARE @connected int = (?:[^']|'(?:[^']|'')*')*?THROW 50000, @connectedRefusal, 1; END/.exec(
        sql,
      )?.[0];
    const mats = connectedRefusal(buildFinalLogBackupSql(plan, 'Sales'));

    expect(mats).toMatch(
      /IF @connected > 0 AND \(SELECT COUNT\(\*\) FROM \[Sales\]\.sys\.filegroups WHERE type = 'FX'\) > 0 BEGIN/,
    );
    expect(connectedRefusal(buildManualFinalLogBackupSql(plan))).toBe(mats);
  });

  it('backs the logs up to the logs folder in S3', () => {
    const sql = logBackupStep(s3Plan, 'Sales');

    expect(sql).toContain(`N'${endpoint}/Sales/logs/Sales_'`);
  });

  // A log backup that waited for another would otherwise be named with the LSN that one starts at.
  it('names each log backup only once no other of its database is running', () => {
    const sql = logBackupStep(plan, 'Sales');
    const order = [
      "@LockMode = 'Exclusive'",
      'DECLARE @file',
      'BACKUP LOG',
      'sp_releaseapplock',
    ].map((step) => sql.indexOf(step));

    expect(order).not.toContain(-1);
    expect(order).toEqual([...order].sort((a, b) => a - b));
  });

  it('removes its job only if it is there, so the step can run again', () => {
    const lines = buildRemoveLogBackupJobSql(plan).split('\n');
    const deletion = lines.findIndex((line) => line.includes('sp_delete_job'));

    expect(lines[deletion - 1]).toMatch(/^IF EXISTS .*sysjobs_view/);
  });

  it('refuses a job name that would break out of the text or the SQL it goes into', () => {
    expect(() => logBackupJobName("x`'; DROP")).toThrow('"x`\'; DROP"');
  });

  // Without it, the login sees only its own session, so the checks after it
  // would find nothing.
  it("refuses a final log backup, MAT's or yours, by a login that cannot see the other sessions, before it checks for them", () => {
    for (const sql of [
      buildFinalLogBackupSql(plan, 'Sales'),
      buildManualFinalLogBackupSql(plan),
    ]) {
      const permission = sql.indexOf(
        "IF ISNULL(HAS_PERMS_BY_NAME(NULL, NULL, 'VIEW SERVER STATE'), 0) = 0",
      );
      const firstCheck = sql.indexOf('DECLARE @openWriters');

      expect(permission).toBeGreaterThanOrEqual(0);
      expect(firstCheck).toBeGreaterThan(permission);
      expect(sql.slice(permission, firstCheck)).toContain('THROW 50000');
    }
  });

  it('refuses a database name that would break out of the SQL it goes into', () => {
    const builders = {
      openWritersSql,
      otherSessionsSql,
      memoryOptimizedFilegroupsSql,
    };
    for (const [builder, build] of Object.entries(builders)) {
      for (const databaseName of [
        'x]; DROP DATABASE y; --',
        "x'; DROP DATABASE y; --",
      ]) {
        expect(() => build({ databaseName }), builder).toThrow(
          `Cannot use database name "${databaseName}"`,
        );
      }
    }
  });

  it('refuses anything but a database to check', () => {
    const sql = '1) OR (1 = 1' as never;

    expect(() => openWritersSql(sql)).toThrow(
      'MAT checks only a database it names',
    );
    expect(() => otherSessionsSql(sql)).toThrow(
      'MAT checks only a database it names',
    );
    expect(() => memoryOptimizedFilegroupsSql(sql)).toThrow(
      'MAT reads the filegroups only of a database it names',
    );
  });

  it('reports a write from the start of the final log backup on, which it may not hold', () => {
    expect(
      buildWriteAfterFinalLogSql('Sales', {
        device: 'D:\\Backups\\Sales\\logs\\Sales_final.trn',
      }),
    ).toContain('w.last_write >= b.backup_start_date');
  });
});
