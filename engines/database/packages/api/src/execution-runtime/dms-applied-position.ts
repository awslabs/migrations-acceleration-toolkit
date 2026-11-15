/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * How far a running DMS CDC task has applied the Source, read from the
 * Target's task recovery table, `<ControlSchema>."awsdms_txn_state"`
 * (TargetMetadata.TaskRecoveryTableEnabled, set by migration-sync-stack.ts.template).
 *
 * Measured with DMS 3.5.4 (Oracle Binary Reader and LogMiner,
 * BatchApplyEnabled false):
 * - While the task runs, the table's CHECKPOINT moves with every transaction
 *   DMS applies, and its SCN is that transaction's commit SCN. The API's
 *   RecoveryCheckpoint does not move until the task stops.
 * - After a stop, the table's last CHECKPOINT and the API's are the same string.
 * - DMS writes this table only when it writes to the Target. Once the
 *   application is quiesced, nothing in scope is left to apply, and commits
 *   outside the migration do not help: DMS skips them at SOURCE_CAPTURE. With
 *   ControlTablesSettings.StatusTableEnabled off, the SCN stays at the last
 *   applied commit on a quiet Source; with it on, the status table's write
 *   about once a minute moves it. Stopping the task also writes it.
 * - A status-table write moves it up to the position DMS has read only when
 *   nothing is left to apply. While a transaction is still waiting to be
 *   applied, the position stays below that transaction's commit, so the AF1
 *   gate cannot clear ahead of the data.
 */

// One Oracle identifier, unquoted form. Both values are spliced into SQL, so
// nothing else gets through.
const SCHEMA_RE = /^[A-Za-z][A-Za-z0-9_$#]{0,127}$/;
const TASK_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9-]{0,254}$/;

/**
 * The CHECKPOINT row for one task. `taskName` is the task's resource ID (the
 * last segment of its ARN), which is what DMS writes to TASK_NAME. Never
 * raises: a missing table (a task deployed before the setting was on) is
 * reported apart from any other failure.
 */
export function buildAppliedPositionSql(
  controlSchema: string,
  taskName: string,
): string {
  if (!SCHEMA_RE.test(controlSchema)) {
    throw new Error(`Invalid DMS control schema: ${controlSchema}`);
  }
  if (!TASK_NAME_RE.test(taskName)) {
    throw new Error(`Invalid DMS task name: ${taskName}`);
  }
  const schema = controlSchema.toUpperCase();
  return `
SET SERVEROUTPUT ON
SET LINESIZE 32767
DECLARE
  v_checkpoint VARCHAR2(4000);
BEGIN
  -- One task can have several rows, one per SERVER_NAME (a task moved to
  -- another replication instance, a Multi-AZ failover): take the newest.
  EXECUTE IMMEDIATE 'SELECT checkpoint FROM "${schema}"."awsdms_txn_state" WHERE task_name = :1 ORDER BY state_time DESC FETCH FIRST 1 ROW ONLY'
    INTO v_checkpoint USING '${taskName}';
  DBMS_OUTPUT.PUT_LINE('MAT_TXN_CHECKPOINT:' || v_checkpoint);
EXCEPTION
  WHEN NO_DATA_FOUND THEN
    DBMS_OUTPUT.PUT_LINE('MAT_TXN_NO_ROW');
  WHEN OTHERS THEN
    IF SQLCODE = -942 THEN
      DBMS_OUTPUT.PUT_LINE('MAT_TXN_NO_TABLE');
    ELSE
      DBMS_OUTPUT.PUT_LINE('MAT_TXN_ERROR:' || SQLERRM);
    END IF;
END;
/
EXIT;
`.trim();
}

export type AppliedPosition =
  /** The commit SCN of the last transaction DMS applied, as a decimal string. */
  | { kind: 'scn'; scn: string; checkpoint: string }
  /** The task has no recovery table: deployed before TaskRecoveryTableEnabled. */
  | { kind: 'no-table' }
  /** The table exists but the task has written no row yet. */
  | { kind: 'no-row' }
  /** Anything else, including a checkpoint in a format this does not know. */
  | { kind: 'unreadable'; detail: string };

/**
 * The Source SCN in a DMS Oracle checkpoint. Its shape depends on the reader
 * the Source endpoint uses (migration-sync-stack.ts.template picks Binary
 * Reader for a CDB and LogMiner otherwise):
 * - Binary Reader: `checkpoint:V1#<n>#<wrap>.<base>.<…>:<log seq>.<block>.<offset>#…`,
 *   where `<wrap>.<base>` is the SCN in hex (wrap × 2^32 + base). Confirmed
 *   against the Source's SCN_TO_TIMESTAMP.
 * - LogMiner: `checkpoint:V1#<n>#<hex, no dots>#…`, whose first 16 hex digits
 *   are the SCN. While DMS is applying, the checkpoint carries a second
 *   position after `#0#<n>#`; the first is the lower of the two, and is the
 *   one read. Measured with DMS 3.5.4 and an SE2 19c non-CDB Source: both
 *   positions matched the Source's commit SCNs exactly, and the decoded values
 *   agreed with SCN_TO_TIMESTAMP.
 * Any other shape is null, not a guess.
 */
export function scnFromCheckpoint(checkpoint: string): string | null {
  const trimmed = checkpoint.trim();
  const binaryReader =
    /^checkpoint:V1#\d+#([0-9a-fA-F]{8})\.([0-9a-fA-F]{8})\./.exec(trimmed);
  if (binaryReader) {
    return (
      (BigInt(`0x${binaryReader[1]}`) << 32n) +
      BigInt(`0x${binaryReader[2]}`)
    ).toString();
  }
  const logMiner = /^checkpoint:V1#\d+#([0-9a-fA-F]{16})[0-9a-fA-F]+#/.exec(
    trimmed,
  );
  if (logMiner) return BigInt(`0x${logMiner[1]}`).toString();
  return null;
}

export function parseAppliedPosition(stdout: string): AppliedPosition {
  if (/^MAT_TXN_NO_TABLE\s*$/m.test(stdout)) return { kind: 'no-table' };
  if (/^MAT_TXN_NO_ROW\s*$/m.test(stdout)) return { kind: 'no-row' };
  const checkpoint = /^MAT_TXN_CHECKPOINT:(.*)$/m.exec(stdout)?.[1]?.trim();
  if (checkpoint) {
    const scn = scnFromCheckpoint(checkpoint);
    return scn
      ? { kind: 'scn', scn, checkpoint }
      : {
          kind: 'unreadable',
          detail: `checkpoint in an unknown format: ${checkpoint}`,
        };
  }
  const detail =
    /^MAT_TXN_ERROR:(.*)$/m.exec(stdout)?.[1]?.trim() ??
    /(ORA-\d{5}|SP2-\d{4})[^\n]*/.exec(stdout)?.[0] ??
    'no output from the recovery table query';
  return { kind: 'unreadable', detail };
}

/** Whether `applied` has reached `frozen` (both decimal SCN strings). */
export function hasReachedScn(applied: string, frozen: string): boolean {
  return BigInt(applied) >= BigInt(frozen);
}
