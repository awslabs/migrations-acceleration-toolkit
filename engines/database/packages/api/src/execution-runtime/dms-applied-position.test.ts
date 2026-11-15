/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { describe, it, expect } from 'vitest';
import {
  buildAppliedPositionSql,
  hasReachedScn,
  parseAppliedPosition,
  scnFromCheckpoint,
} from './dms-applied-position.js';

// Real checkpoints (DMS 3.5.4, Binary Reader). The decoded SCNs were checked
// against the Source's SCN_TO_TIMESTAMP and commit SCNs.
const MEASURED = [
  [
    'checkpoint:V1#13525#00000000.0199d673.00000001.003c.00.0000:128.86212.16#0#0#*#0#18205',
    '26859123',
  ],
  [
    'checkpoint:V1#76625#00000000.01a172bb.00000001.0000.00.0000:131.86187.16#0#0#*#0#18565',
    '27357883',
  ],
  [
    'checkpoint:V1#77309#00000000.01a18f85.00000001.0000.00.0000:131.94159.16#0#0#*#0#18805',
    '27365253',
  ],
] as const;

// A real LogMiner checkpoint (DMS 3.5.4, SE2 19c non-CDB). The Source's
// CURRENT_SCN just after the commit it follows was 16038569; SCN_TO_TIMESTAMP
// and the Source's commit SCNs agreed with the decoded values.
const MEASURED_LOGMINER =
  'checkpoint:V1#9980#0000000000F4BAA601000001000000780004562D016C00000000000000F4BA4A#0#0#*#0#8833';

describe('scnFromCheckpoint', () => {
  it.each(MEASURED)('reads the SCN in %s', (checkpoint, scn) => {
    expect(scnFromCheckpoint(checkpoint)).toBe(scn);
  });

  it('reads the SCN in a LogMiner checkpoint from its first 16 hex digits', () => {
    expect(scnFromCheckpoint(MEASURED_LOGMINER)).toBe('16038566');
  });

  it('reads the first, lower position while DMS is applying, never the second', () => {
    // From the same run at 17:00:31Z, mid-apply: both positions are commit SCNs
    // on the Source (16047004 and 16047008).
    expect(
      scnFromCheckpoint(
        'checkpoint:V1#12889#0000000000F4DB9C01000001000000780004B12E009400000000000000F4D979#0#14957#0000000000F4DBA001000001000000780004B131009400000000000000F4DB9F#0#15553',
      ),
    ).toBe('16047004');
  });

  it('includes the wrap, so an SCN past 2^32 is not cut short', () => {
    expect(
      scnFromCheckpoint(
        'checkpoint:V1#1#00000002.00000001.00000001.0000.00.0000:1.1.16#0#0#*#0#1',
      ),
    ).toBe((2n * 2n ** 32n + 1n).toString());
  });

  it.each([
    'checkpoint:V1#34#00000132/0F000E48#0#0#*#0#121', // the docs' non-Oracle sample
    'checkpoint:V2#1#00000000.0199d673.00000001.0000.00.0000:1.1.16#0#0#*#0#1',
    'checkpoint:V1#9980#0000000000F4BAA6#0#0#*#0#8833', // nothing after the SCN
    'checkpoint:V1#9980#0000000000F4BAA601000001', // the field never ends
    '',
  ])('does not guess at a checkpoint in another format: %j', (checkpoint) => {
    expect(scnFromCheckpoint(checkpoint)).toBeNull();
  });
});

describe('parseAppliedPosition', () => {
  it('reads the checkpoint row', () => {
    expect(
      parseAppliedPosition(`\nMAT_TXN_CHECKPOINT:${MEASURED[1][0]}\n`),
    ).toEqual({ kind: 'scn', scn: '27357883', checkpoint: MEASURED[1][0] });
  });

  it('tells a missing table (a task deployed before the setting) apart', () => {
    expect(parseAppliedPosition('MAT_TXN_NO_TABLE\n')).toEqual({
      kind: 'no-table',
    });
  });

  it('reads a LogMiner checkpoint row', () => {
    expect(
      parseAppliedPosition(`MAT_TXN_CHECKPOINT:${MEASURED_LOGMINER}\n`),
    ).toEqual({ kind: 'scn', scn: '16038566', checkpoint: MEASURED_LOGMINER });
  });

  it('reports a table with no row for the task yet', () => {
    expect(parseAppliedPosition('MAT_TXN_NO_ROW\n')).toEqual({
      kind: 'no-row',
    });
  });

  it('reports a checkpoint it cannot decode as unreadable, never as an SCN', () => {
    expect(
      parseAppliedPosition('MAT_TXN_CHECKPOINT:checkpoint:V9#garbage\n'),
    ).toMatchObject({
      kind: 'unreadable',
      detail: expect.stringMatching(/unknown format/),
    });
  });

  it('reports a failed login as unreadable', () => {
    expect(
      parseAppliedPosition('ERROR:\nORA-01017: invalid username/password\n'),
    ).toMatchObject({
      kind: 'unreadable',
      detail: expect.stringMatching(/ORA-01017/),
    });
  });
});

describe('buildAppliedPositionSql', () => {
  it('reads the task row of the recovery table in the control schema', () => {
    const sql = buildAppliedPositionSql('admin', 'srcb-pdb1-cdc-only');
    expect(sql).toContain(
      'FROM "ADMIN"."awsdms_txn_state" WHERE task_name = :1',
    );
    expect(sql).toContain("USING 'srcb-pdb1-cdc-only'");
    // Several rows per task (one per replication server): the newest wins.
    expect(sql).toContain('ORDER BY state_time DESC FETCH FIRST 1 ROW ONLY');
    expect(sql).toContain('SQLCODE = -942');
  });

  it.each([
    ['ADMIN"; DROP TABLE x; --', 'task'],
    ['ADMIN', "task' OR '1'='1"],
  ])(
    'refuses a schema or task name that is not a plain identifier',
    (schema, task) => {
      expect(() => buildAppliedPositionSql(schema, task)).toThrow(/Invalid/);
    },
  );
});

describe('hasReachedScn', () => {
  it('compares SCNs as numbers, not strings', () => {
    expect(hasReachedScn('100000000', '99999999')).toBe(true);
    expect(hasReachedScn('27357883', '27357886')).toBe(false);
    expect(hasReachedScn('27357886', '27357886')).toBe(true);
  });
});
