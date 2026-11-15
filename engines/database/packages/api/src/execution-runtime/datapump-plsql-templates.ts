/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { ORACLE_DB_IDENTIFIER_RE } from '../schema/db-identifier.js';

/**
 * PL/SQL block builders for the DataPump Export and Import tasks (§6.4.1 B1-B3).
 * Pure string templates — no I/O. Run via sqlplus-executor.ts's
 * runSqlFile/runSqlInline against the Source (Export) or Target (Import)
 * connection.
 */

const ORACLE_IDENTIFIER_RE = /^[A-Za-z][A-Za-z0-9_$#]*$/;

// ─── Interpolation guards ───────────────────────────────────────────────────
//
// Every value these builders interpolate lands inside a single-quoted PL/SQL
// literal in a block that runs with high privilege — as the RDS master user
// (`ADMIN`) on the Target, and as a `DATAPUMP_EXP_FULL_DATABASE` holder on the
// Source. A value carrying a quote closes the literal and the rest of it is
// parsed as PL/SQL, so whoever can supply that value can execute arbitrary
// PL/SQL at those privileges.
//
// That is reachable rather than theoretical: `dumpFileName` is
// `<dbIdentifier>-<migrationId>.dmp`, and `dbIdentifier` is inventory data
// declared `z.string().min(1)` — an operator edits it in Review Inventory or
// imports it from a CSV. Those entry points now check it too
// (`schema/db-identifier.ts`), but an inventory saved before they did is not,
// so the check here stays.
//
// Escaping was rejected in favour of rejecting: doubling quotes would make a
// name like `O'X` "work", which is the wrong outcome. Every value below is also
// a file name, an Oracle DIRECTORY object, an S3 key or a job name, so a value
// that fails these checks could not have functioned anyway — it would have
// failed later, in S3 or in DataPump, with an error that says far less. This
// matches how `buildSchemaExprValue` and the Phase 9 templates already treat
// `migrationSchemas`.

/** Rejects `value` unless it matches `re`. */
function assertMatches(
  value: string,
  re: RegExp,
  what: string,
  expected: string,
): void {
  if (!re.test(value)) {
    throw new Error(
      `Invalid ${what} for DataPump: '${value}' — expected ${expected}. ` +
        'This value is interpolated into a privileged PL/SQL block, so anything ' +
        'outside that form is rejected rather than escaped.',
    );
  }
}

/**
 * A DataPump job name. Not an Oracle identifier despite naming the job's master
 * table: MAT's own names are `mat-import-<project>-<uuid>`, so the hyphen has to be
 * allowed. Bounded at 128 to match Oracle's identifier limit — a longer name
 * fails inside DBMS_DATAPUMP, not here.
 */
const JOB_NAME_RE = /^[A-Za-z][A-Za-z0-9_$#-]{0,127}$/;

/**
 * A file name inside an Oracle DIRECTORY — the `.dmp` and the DataPump `.log`.
 *
 * No `/` or `\`, and no leading `.`: `UTL_FILE.FREMOVE`, `BFILENAME` and
 * `DBMS_DATAPUMP.ADD_FILE` all resolve the name against the DIRECTORY object,
 * so a separator would reach outside the directory the grant was scoped to and
 * turn a dump-file name into a path. Deleting the wrong file matters most for
 * `buildFremoveSql`, which is a FREMOVE that swallows every exception.
 */
const FILE_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,254}$/;

/** An Oracle DIRECTORY object name (`DATA_PUMP_DIR`). */
const DIRECTORY_NAME_RE = /^[A-Za-z][A-Za-z0-9_$#]{0,127}$/;

/** An S3 bucket name, per S3's own naming rules. */
const S3_BUCKET_RE = /^[a-z0-9][a-z0-9.-]{1,62}$/;

/**
 * The task id `rdsadmin_s3_tasks.download_from_s3` returns, which MAT reads
 * back out of DBMS_OUTPUT with `/MAT_TASK_ID:(\S+)/` and interpolates into
 * `'dbtask-<id>.log'`.
 *
 * Digits and hyphens, not digits alone: a real id from an ap-southeast-2 RDS
 * for Oracle 19c run reads `1785212641337-8` (epoch milliseconds, then a
 * counter). Re-checked here rather than trusted for having come from the
 * database, because `\S+` would carry a quote through — and the instance on the
 * other end of this connection is the system being migrated, not a trusted
 * component.
 */
const RDS_TASK_ID_RE = /^\d[\d-]{0,63}$/;

/** An SCN, as read back by `parseScnFromOutput`. */
const SCN_RE = /^\d{1,20}$/;

const TABLE_EXISTS_ACTIONS = new Set(['SKIP', 'APPEND', 'TRUNCATE', 'REPLACE']);

function assertJobName(jobName: string): void {
  assertMatches(
    jobName,
    JOB_NAME_RE,
    'job name',
    'a name of letters, digits, _ $ # or - starting with a letter (max 128)',
  );
}

function assertFileName(fileName: string, what = 'file name'): void {
  assertMatches(
    fileName,
    FILE_NAME_RE,
    what,
    'a bare file name of letters, digits, . _ or - with no path separator',
  );
}

function assertDirectoryName(directoryName: string): void {
  assertMatches(
    directoryName,
    DIRECTORY_NAME_RE,
    'directory object name',
    'an Oracle identifier (letters, digits, _ $ #) starting with a letter',
  );
}

/**
 * The dump file's name, `<dbIdentifier>-<migrationId>.dmp` — the one name the
 * Export writes, the operator uploads to S3, and the Import reads, so it is
 * built here rather than restated at each of those three call sites.
 *
 * `dbIdentifier` is checked with its own message because it is the only part an
 * operator can act on: the guards below would otherwise reject the assembled
 * `.dmp` name and leave them to work out which field produced it. It is
 * inventory data (`z.string().min(1)`), editable in Review Inventory and
 * importable from a CSV, and it reaches a privileged PL/SQL literal from there.
 *
 * The same characters are also what make the name usable at all: it is an S3
 * object key and a file in an Oracle DIRECTORY, so a space or a quote would fail
 * later regardless — just with an error that points nowhere near the inventory.
 */
/**
 * A DataPump job name that is unique per database: `mat-<operation>-<project>-<migration-id>`.
 * Two records on the same database must not share one, or the later job stops
 * the earlier one and takes over its name.
 */
export function buildJobName(
  operation: 'export' | 'import',
  projectName: string,
  migrationId: string,
): string {
  const head = `mat-${operation}-`;
  const tail = `-${migrationId}`;
  const jobName = `${head}${projectName.slice(0, 128 - head.length - tail.length)}${tail}`;
  assertJobName(jobName);
  return jobName;
}

export function buildDumpFileName(
  dbIdentifier: string,
  migrationId: string,
): string {
  if (!ORACLE_DB_IDENTIFIER_RE.test(dbIdentifier)) {
    throw new Error(
      `Database Identifier '${dbIdentifier}' cannot be used as a DataPump dump file name — ` +
        'it must be letters, digits, dots, underscores or hyphens, starting with a letter or digit. ' +
        'The dump file is named <db-identifier>-<migration-id>.dmp and is both an S3 object key and ' +
        'a file inside an Oracle directory. Correct the Database Identifier in Review Inventory.',
    );
  }
  const dumpFileName = `${dbIdentifier}-${migrationId}.dmp`;
  assertFileName(dumpFileName, 'dump file name');
  return dumpFileName;
}

/**
 * Preamble for every block that reports back through DBMS_OUTPUT.
 *
 * `SET LINESIZE` is not cosmetic here. sqlplus defaults to 80 columns and hard
 * -wraps DBMS_OUTPUT at that width, consuming the character it breaks on — so a
 * marker longer than 80 arrives split across two lines with a space missing, and
 * the `MAT_*:(.+)` parsers, which match a single line, silently keep only the
 * first 80 characters. Measured: the Import error
 * `ORA-01924: role 'DB_DEVELOPER_ROLE' not granted or does not exist`
 * reached MAT as `...or does` — truncated mid-word, and not reconstructable
 * because the wrap ate the space.
 *
 * Applied uniformly rather than only to the two markers that overflow today
 * (MAT_IMPORT_ERROR at SUBSTR 300, MAT_DUMP_INFO_ERROR at SUBSTR 200): the
 * failure is silent, so a marker that grows past 80 later would lose data
 * without any error to notice. 32767 is sqlplus's maximum and matches
 * DBMS_OUTPUT.PUT_LINE's own per-line limit.
 */
export const SERVEROUTPUT_HEADER = `SET SERVEROUTPUT ON
SET LINESIZE 32767`;

/**
 * A DataPump dump file is only readable by an Import at or above the version
 * that wrote it — the format is forward-compatible, never backward. So a Source
 * newer than the Target must be told to emit the older format via
 * `DBMS_DATAPUMP.OPEN(version => ...)`, or the Import fails at the dump file's
 * ADD_FILE with a bare `ORA-39001: invalid argument value` (the log ADD_FILE
 * still succeeds, since only the dump file's header is parsed).
 *
 * This is the normal shape of an Oracle-to-RDS migration, not an edge case: RDS
 * for Oracle offers only 19c for `oracle-se2`/`oracle-ee`, so any Source above
 * 19c downgrades. MAT's own assessment recommends 19c for exactly that reason.
 *
 * The decision is made in PL/SQL rather than in TypeScript, because the Source's
 * real version is only knowable at the Source. `dbEngineVersion` in the
 * inventory is discovery/CSV data an operator can edit in Review Inventory, and
 * a stale or hand-corrected value here would silently produce an unreadable
 * dump — the failure this whole function exists to prevent. `DBMS_DB_VERSION` is
 * a PL/SQL package constant, so it needs no privileges (unlike `v$instance`,
 * which a least-privilege export user may not be granted).
 *
 * When the Target is at or above the Source the clause is omitted entirely,
 * leaving DataPump's `COMPATIBLE` default: emitting a *newer* format than the
 * Source is impossible anyway (verified — `version => '26.0.0'` on a 23c Source
 * raises ORA-39001), and the Source's native format is already readable by a
 * newer Target.
 */
function buildVersionClause(targetVersion: number | undefined): {
  decl: string;
  init: string;
  arg: string;
} {
  if (targetVersion === undefined) {
    return { decl: '', init: '', arg: '' };
  }
  if (!Number.isInteger(targetVersion) || targetVersion < 10) {
    throw new Error(
      `Invalid DataPump target version for Export: ${targetVersion} — expected an integer Oracle major version (>= 10).`,
    );
  }
  return {
    decl: `\n  v_version VARCHAR2(30) := 'COMPATIBLE';`,
    init: `
  -- Downgrade the dump format only when the Target is older than the Source;
  -- a dump can never be written in a version newer than the Source itself.
  IF DBMS_DB_VERSION.VERSION > ${targetVersion} THEN
    v_version := '${targetVersion}.0.0';
  END IF;
`,
    arg: ', version => v_version',
  };
}

/**
 * The `SCHEMA_EXPR` metadata filter takes a SQL fragment as a *PL/SQL string
 * literal*, so the schema names inside it need their quotes doubled —
 * `value => 'IN (''MATSCHEMA'')'`. Writing `'IN ('MATSCHEMA')'` instead ends
 * the literal at the second quote and fails to compile with ORA-06550.
 *
 * migrationSchemas is operator-editable inventory data (Review Inventory /
 * CSV), so names are validated rather than concatenated blind: anything that
 * is not a plain Oracle identifier is rejected instead of being escaped into
 * a filter that would silently match nothing.
 */
function buildSchemaExprValue(schemas: string[]): string {
  if (schemas.length === 0) {
    throw new Error(
      'No schemas given for the DataPump Export SCHEMA_EXPR filter — at least one is required.',
    );
  }
  const invalid = schemas.filter((s) => !ORACLE_IDENTIFIER_RE.test(s));
  if (invalid.length > 0) {
    throw new Error(
      `Invalid Oracle schema name(s) for DataPump Export: ${invalid.join(', ')}`,
    );
  }
  return `IN (${schemas.map((s) => `''${s}''`).join(',')})`;
}

/**
 * B1: kick off an Export job via DBMS_DATAPUMP (Hybrid mode, §6.4.1 B1). The
 * job is idempotent by name — a re-run first drops any prior job with the
 * same name so a failed/refresh Export can restart cleanly (§5.2 Q2A
 * refresh loop). SHA-256 of the resulting .dmp is computed in-session via
 * DBMS_CRYPTO.HASH and written as `<jobName>.sha256` alongside the .dmp in
 * DATA_PUMP_DIR — MAT never holds the .dmp bytes itself (design doc's
 * "hash is always computed inside the Oracle session" invariant).
 *
 * Stopping the prior job is not enough for that re-run to work: the .dmp it
 * left in DATA_PUMP_DIR outlives the job, and ADD_FILE defaults to refusing a
 * name that already exists (ORA-31641 / ORA-27038). `reusefile => 1`
 * overwrites it instead, which is what a refresh means here — the dump is a
 * disposable artifact of this job name, and MAT re-hashes whatever the run
 * produces. reusefile is only meaningful for dump files, so the log ADD_FILE
 * leaves it at the default (DataPump truncates the log itself).
 *
 * `targetVersion` is the Target's Oracle major version (19 for RDS for Oracle).
 * See buildVersionClause for why it is needed and why the comparison happens
 * in PL/SQL.
 *
 * `flashbackScn` pins the Export to a consistent SCN snapshot via
 * `DBMS_DATAPUMP.SET_PARAMETER('FLASHBACK_SCN', …)` (DBMS_DATAPUMP.OPEN has no
 * direct FLASHBACK_SCN argument, so it is set as a job parameter before
 * START_JOB). Path B passes it so the dump and the DMS CdcStartPosition are the
 * same point in time; Path A omits it, having quiesced the Source instead.
 * It used to be a separate `buildExportScnSql` that was this function copied
 * with one extra line, and the two had already drifted in their comments.
 */
export function buildExportSql(params: {
  jobName: string;
  schemas: string[];
  dumpFileName: string;
  targetVersion?: number;
  flashbackScn?: string;
}): string {
  assertJobName(params.jobName);
  assertFileName(params.dumpFileName, 'dump file name');
  const schemaExpr = buildSchemaExprValue(params.schemas);
  const version = buildVersionClause(params.targetVersion);
  const flashback = buildFlashbackScnClause(params.flashbackScn);
  return `
DECLARE
  h1 NUMBER;${version.decl}
BEGIN
  BEGIN
    h1 := DBMS_DATAPUMP.ATTACH('${params.jobName}');
    DBMS_DATAPUMP.STOP_JOB(h1, 1, 0);
  EXCEPTION WHEN OTHERS THEN NULL;
  END;
${version.init}
  h1 := DBMS_DATAPUMP.OPEN(operation => 'EXPORT', job_mode => 'SCHEMA', job_name => '${params.jobName}'${version.arg});
  DBMS_DATAPUMP.ADD_FILE(handle => h1, filename => '${params.dumpFileName}', directory => 'DATA_PUMP_DIR', filetype => DBMS_DATAPUMP.KU$_FILE_TYPE_DUMP_FILE, reusefile => 1);
  DBMS_DATAPUMP.ADD_FILE(handle => h1, filename => '${params.jobName}.log', directory => 'DATA_PUMP_DIR', filetype => DBMS_DATAPUMP.KU$_FILE_TYPE_LOG_FILE);
  DBMS_DATAPUMP.METADATA_FILTER(handle => h1, name => 'SCHEMA_EXPR', value => '${schemaExpr}');${flashback}
  DBMS_DATAPUMP.START_JOB(h1);
  DBMS_DATAPUMP.DETACH(h1);
END;
/
EXIT;
`.trim();
}

/**
 * The FLASHBACK_SCN SET_PARAMETER line, or nothing when no SCN was given.
 *
 * The SCN is interpolated unquoted, as the NUMBER that SET_PARAMETER wants. Its
 * only supplier is parseScnFromOutput (`/MAT_SCN:(\d+)/`), so the assertion
 * restates a constraint that already holds rather than adding one — but
 * unquoted interpolation is the one place where a non-numeric value would be
 * PL/SQL outright, so it is not left resting on a caller's regex.
 */
function buildFlashbackScnClause(scn: string | undefined): string {
  if (scn === undefined) return '';
  assertMatches(scn, SCN_RE, 'FLASHBACK_SCN', 'a decimal SCN');
  return `\n  DBMS_DATAPUMP.SET_PARAMETER(handle => h1, name => 'FLASHBACK_SCN', value => ${scn});`;
}

/** Poll job state via DBMS_DATAPUMP.GET_STATUS (§6.4.1 B1). Prints the line
 * parseJobState reads, plus the session counts parseJobWorkers reads. */
export function buildStatusCheckSql(jobName: string): string {
  assertJobName(jobName);
  return `
${SERVEROUTPUT_HEADER}
DECLARE
  h1 NUMBER;
  job_state VARCHAR2(30) := 'UNDEFINED';
  status_tab KU\$_STATUS;
  dp_sessions NUMBER;
  attached NUMBER;
BEGIN
  h1 := DBMS_DATAPUMP.ATTACH('${jobName}');
  DBMS_DATAPUMP.GET_STATUS(h1, DBMS_DATAPUMP.KU\$_STATUS_JOB_STATUS, -1, job_state, status_tab);
  DBMS_OUTPUT.PUT_LINE('MAT_JOB_STATE:' || job_state);
  BEGIN
    SELECT datapump_sessions, attached_sessions INTO dp_sessions, attached
      FROM user_datapump_jobs WHERE job_name = '${jobName}';
    DBMS_OUTPUT.PUT_LINE('MAT_JOB_SESSIONS:' || dp_sessions || ',' || attached);
  EXCEPTION WHEN OTHERS THEN NULL;
  END;
  DBMS_DATAPUMP.DETACH(h1);
EXCEPTION WHEN OTHERS THEN
  DBMS_OUTPUT.PUT_LINE('MAT_JOB_STATE:NOT RUNNING');
END;
/
EXIT;
`.trim();
}

/**
 * Read the Export job's log file to settle whether a job that is no longer
 * attachable actually finished (§6.4.1 B1).
 *
 * DBMS_DATAPUMP destroys the job — and its master table — as soon as it
 * completes, so ATTACH then raises ORA-31626 and buildStatusCheckSql reports
 * `NOT RUNNING`. That state is genuinely ambiguous: the job may have finished
 * seconds before the poll, or it may never have run at all. The log file
 * DataPump writes alongside the .dmp is the only durable record, so MAT reads
 * it rather than guessing. Prints one line MAT parses with parseLogOutcome.
 */
export function buildReadImportLogSql(params: {
  directoryName: string;
  logFileName: string;
}): string {
  assertDirectoryName(params.directoryName);
  assertFileName(params.logFileName, 'log file name');
  return `
${SERVEROUTPUT_HEADER}
DECLARE
  v_done    BOOLEAN := FALSE;
  v_errs    BOOLEAN := FALSE;
  v_line    VARCHAR2(4000);
BEGIN
  -- Read line by line rather than into one CLOB: an Import log carries a line
  -- per object type plus one per table, so a schema of any size overflows
  -- VARCHAR2(4000). BFILE/CLOB loading is also unavailable here — on RDS the
  -- log lives in the managed DATA_PUMP_DIR, which rds_file_util reads but
  -- DBMS_LOB.FILEOPEN cannot.
  FOR rec IN (
    SELECT text FROM TABLE(rdsadmin.rds_file_util.read_text_file(
      '${params.directoryName}', '${params.logFileName}'))
  ) LOOP
    v_line := UPPER(rec.text);
    IF INSTR(v_line, 'SUCCESSFULLY COMPLETED') > 0 THEN
      v_done := TRUE;
    ELSIF INSTR(v_line, 'COMPLETED WITH') > 0 THEN
      v_errs := TRUE;
    END IF;
  END LOOP;
  IF v_done THEN
    DBMS_OUTPUT.PUT_LINE('MAT_LOG_OUTCOME:COMPLETED');
  ELSIF v_errs THEN
    DBMS_OUTPUT.PUT_LINE('MAT_LOG_OUTCOME:COMPLETED_WITH_ERRORS');
  ELSE
    DBMS_OUTPUT.PUT_LINE('MAT_LOG_OUTCOME:UNKNOWN');
  END IF;
EXCEPTION WHEN OTHERS THEN
  DBMS_OUTPUT.PUT_LINE('MAT_LOG_OUTCOME:NO_LOG');
END;
/
EXIT;
`.trim();
}

/**
 * Collect the ORA- errors an Import logged, so a `COMPLETED_WITH_ERRORS`
 * outcome can be reported to the operator instead of just counted (§6.4.1 B3).
 *
 * Row-limited because the point is to characterise the failures, not to mirror
 * the whole log: a schema-wide problem repeats the same ORA- code once per
 * object, and the log itself stays on the instance for the full picture.
 */
export function buildReadImportErrorsSql(params: {
  directoryName: string;
  logFileName: string;
}): string {
  assertDirectoryName(params.directoryName);
  assertFileName(params.logFileName, 'log file name');
  return `
${SERVEROUTPUT_HEADER}
DECLARE
  v_count NUMBER := 0;
BEGIN
  FOR rec IN (
    SELECT text FROM TABLE(rdsadmin.rds_file_util.read_text_file(
      '${params.directoryName}', '${params.logFileName}'))
    WHERE INSTR(text, 'ORA-') > 0
  ) LOOP
    EXIT WHEN v_count >= 20;
    v_count := v_count + 1;
    DBMS_OUTPUT.PUT_LINE('MAT_IMPORT_ERROR:' || SUBSTR(rec.text, 1, 300));
  END LOOP;
EXCEPTION WHEN OTHERS THEN NULL;
END;
/
EXIT;
`.trim();
}

export function parseImportErrors(stdout: string): string[] {
  return [...stdout.matchAll(/MAT_IMPORT_ERROR:(.+)/g)]
    .map((m) => m[1].trim())
    .filter(Boolean);
}

export function buildReadExportLogSql(logFileName: string): string {
  assertFileName(logFileName, 'log file name');
  return `
${SERVEROUTPUT_HEADER}
DECLARE
  f BFILE;
  log_clob CLOB;
  dest_offset INTEGER := 1;
  src_offset INTEGER := 1;
  csid NUMBER := 0;
  lang_ctx INTEGER := DBMS_LOB.DEFAULT_LANG_CTX;
  warn INTEGER;
BEGIN
  DBMS_LOB.CREATETEMPORARY(log_clob, TRUE);
  f := BFILENAME('DATA_PUMP_DIR', '${logFileName}');
  DBMS_LOB.FILEOPEN(f, DBMS_LOB.FILE_READONLY);
  DBMS_LOB.LOADCLOBFROMFILE(log_clob, f, DBMS_LOB.LOBMAXSIZE, dest_offset, src_offset, csid, lang_ctx, warn);
  DBMS_LOB.FILECLOSE(f);
  IF INSTR(log_clob, 'successfully completed') > 0 THEN
    DBMS_OUTPUT.PUT_LINE('MAT_LOG_OUTCOME:COMPLETED');
  ELSIF INSTR(log_clob, 'completed with') > 0 THEN
    DBMS_OUTPUT.PUT_LINE('MAT_LOG_OUTCOME:COMPLETED_WITH_ERRORS');
  ELSE
    DBMS_OUTPUT.PUT_LINE('MAT_LOG_OUTCOME:UNKNOWN');
  END IF;
  DBMS_LOB.FREETEMPORARY(log_clob);
EXCEPTION WHEN OTHERS THEN
  DBMS_OUTPUT.PUT_LINE('MAT_LOG_OUTCOME:NO_LOG');
END;
/
EXIT;
`.trim();
}

export type LogOutcome =
  | 'COMPLETED'
  | 'COMPLETED_WITH_ERRORS'
  | 'UNKNOWN'
  | 'NO_LOG';

export function parseLogOutcome(stdout: string): LogOutcome {
  const raw = /MAT_LOG_OUTCOME:(.+)/.exec(stdout)?.[1]?.trim();
  if (
    raw === 'COMPLETED' ||
    raw === 'COMPLETED_WITH_ERRORS' ||
    raw === 'NO_LOG'
  ) {
    return raw;
  }
  return 'UNKNOWN';
}

/** Compute the SHA-256 of the .dmp via DBMS_CRYPTO.HASH, reading it through
 * a BFILE in the same directory the Export wrote to (§6.4.1 B1-B2
 * hand-off). Printed as a single hex line MAT parses with
 * parseSha256FromOutput.
 *
 * The BFILE is staged into a temporary BLOB rather than read with
 * DBMS_LOB.SUBSTR: SUBSTR returns a RAW, which PL/SQL caps at 32,767 bytes,
 * and past that limit it yields NULL *without raising* — so RAWTOHEX would
 * silently produce no hash for every real .dmp (the smallest DataPump dump is
 * a few hundred KB). DBMS_CRYPTO.HASH's BLOB overload has no such cap. */
export function buildComputeSha256Sql(dumpFileName: string): string {
  assertFileName(dumpFileName, 'dump file name');
  return `
${SERVEROUTPUT_HEADER}
DECLARE
  f BFILE;
  dump_blob BLOB;
  dest_offset INTEGER := 1;
  src_offset INTEGER := 1;
  raw_hash RAW(32);
BEGIN
  DBMS_LOB.CREATETEMPORARY(dump_blob, TRUE);
  f := BFILENAME('DATA_PUMP_DIR', '${dumpFileName}');
  DBMS_LOB.FILEOPEN(f, DBMS_LOB.FILE_READONLY);
  DBMS_LOB.LOADBLOBFROMFILE(dump_blob, f, DBMS_LOB.LOBMAXSIZE, dest_offset, src_offset);
  DBMS_LOB.FILECLOSE(f);
  raw_hash := DBMS_CRYPTO.HASH(dump_blob, DBMS_CRYPTO.HASH_SH256);
  DBMS_LOB.FREETEMPORARY(dump_blob);
  DBMS_OUTPUT.PUT_LINE('MAT_SHA256:' || RAWTOHEX(raw_hash));
END;
/
EXIT;
`.trim();
}

export type JobState =
  | 'COMPLETED'
  | 'EXECUTING'
  | 'STOPPED'
  | 'NOT RUNNING'
  | 'IDLING'
  | 'UNDEFINED';

export function parseJobState(stdout: string): JobState {
  const match = /MAT_JOB_STATE:(.+)/.exec(stdout);
  const raw = match?.[1]?.trim() ?? 'UNDEFINED';
  if (
    raw === 'COMPLETED' ||
    raw === 'EXECUTING' ||
    raw === 'STOPPED' ||
    raw === 'NOT RUNNING' ||
    raw === 'IDLING'
  ) {
    return raw;
  }
  return 'UNDEFINED';
}

/**
 * Data Pump sessions working the job other than the ones attached to it — the
 * master and its workers. Measured: 2 while a job runs, 1 once it idles after
 * a worker hit a full DATA_PUMP_DIR. Undefined when the counts were not printed.
 */
export function parseJobWorkers(stdout: string): number | undefined {
  const match = /MAT_JOB_SESSIONS:(\d+),(\d+)/.exec(stdout);
  if (!match) return undefined;
  return Number(match[1]) - Number(match[2]);
}

/** Stop a job immediately without keeping its master table, which also removes
 * its partial dump file (measured). Errors are swallowed: a job that is already
 * gone needs no stopping. */
export function buildStopJobSql(jobName: string): string {
  assertJobName(jobName);
  return `
DECLARE
  h1 NUMBER;
BEGIN
  h1 := DBMS_DATAPUMP.ATTACH('${jobName}');
  DBMS_DATAPUMP.STOP_JOB(h1, 1, 0);
EXCEPTION WHEN OTHERS THEN NULL;
END;
/
EXIT;
`.trim();
}

/**
 * Whether the job still exists, read from the job owner's own view. Used to
 * confirm a STOP_JOB: buildStatusCheckSql cannot, because it prints NOT RUNNING
 * whenever ATTACH fails, for any reason (privileges, a master that errors), and
 * so does a job that is gone. Here a job is gone only when its row is.
 */
export function buildJobPresenceSql(jobName: string): string {
  assertJobName(jobName);
  return `
${SERVEROUTPUT_HEADER}
DECLARE
  v_state VARCHAR2(30);
BEGIN
  SELECT state INTO v_state FROM user_datapump_jobs WHERE job_name = '${jobName}';
  DBMS_OUTPUT.PUT_LINE('MAT_JOB_PRESENT:' || v_state);
EXCEPTION
  WHEN NO_DATA_FOUND THEN
    DBMS_OUTPUT.PUT_LINE('MAT_JOB_ABSENT');
  WHEN OTHERS THEN
    DBMS_OUTPUT.PUT_LINE('MAT_JOB_CHECK_ERROR:' || SQLERRM);
END;
/
EXIT;
`.trim();
}

/** What buildJobPresenceSql reported; `unknown` covers no marker at all. */
export function parseJobPresence(
  stdout: string,
):
  | { presence: 'absent' }
  | { presence: 'present'; state: string }
  | { presence: 'unknown' } {
  if (/^MAT_JOB_ABSENT\s*$/m.test(stdout)) return { presence: 'absent' };
  const state = /^MAT_JOB_PRESENT:(.*)$/m.exec(stdout)?.[1]?.trim();
  if (state !== undefined) return { presence: 'present', state };
  return { presence: 'unknown' };
}

export function parseSha256FromOutput(stdout: string): string | undefined {
  return /MAT_SHA256:([0-9A-Fa-f]+)/.exec(stdout)?.[1];
}

/**
 * Report whether the connected user can actually run an Export, so AA1 can fail
 * with the reason instead of with Data Pump's account of it.
 *
 * `DBMS_DATAPUMP.OPEN` creates the job's master table, as this user, in this
 * user's default tablespace. Without a quota there, the whole diagnostic MAT
 * receives is:
 *
 *   ORA-31626: job does not exist
 *   ORA-06512: at "SYS.DBMS_SYS_ERROR", line 79
 *   ORA-06512: at "SYS.DBMS_DATAPUMP", line 1849
 *
 * Measured on Oracle 21c, varying only the quota. Nothing in that
 * chain names a tablespace, a quota, or a table, and Oracle does **not** emit
 * the `ORA-31633: unable to create master table` that would; the underlying
 * `ORA-01536: space quota exceeded` never leaves Data Pump. The same run proved
 * the obvious alternative reading wrong: with a quota, the hyphenated
 * `mat-export-<uuid>` job name works, master table and all, so job-name syntax
 * is not what ORA-31626 is reporting here.
 *
 * `DBMS_CRYPTO` is checked in the same round trip although it is not needed
 * until after the Export. It is the last thing AA1 does (buildComputeSha256Sql),
 * so a missing grant surfaces as `PLS-00201` once the export has already run —
 * hours of work on a production-sized Source, discarded for a grant that was
 * knowable up front.
 *
 * Each check reads what the *session* holds rather than what was granted
 * directly, since MAT's own guidance hands these out through
 * `DATAPUMP_EXP_FULL_DATABASE`: `session_privs` includes privileges arriving via
 * roles, and `all_objects` lists `SYS.DBMS_CRYPTO` only to a user who may
 * execute it. A user with `UNLIMITED TABLESPACE` has no `user_ts_quotas` row at
 * all, so the privilege is checked first and the quota only if it is absent.
 */
export function buildExportUserReadinessSql(): string {
  return `
${SERVEROUTPUT_HEADER}
DECLARE
  v_user VARCHAR2(128);
  v_ts VARCHAR2(128);
  v_count NUMBER;
BEGIN
  SELECT username, default_tablespace INTO v_user, v_ts FROM user_users;
  DBMS_OUTPUT.PUT_LINE('MAT_EXPORT_USER:' || v_user || ':' || v_ts);

  SELECT COUNT(*) INTO v_count FROM session_privs
   WHERE privilege = 'UNLIMITED TABLESPACE';
  IF v_count = 0 THEN
    SELECT COUNT(*) INTO v_count FROM user_ts_quotas
     WHERE tablespace_name = v_ts AND (max_bytes = -1 OR max_bytes > 0);
  END IF;
  DBMS_OUTPUT.PUT_LINE('MAT_EXPORT_READY:QUOTA:' || CASE WHEN v_count > 0 THEN 'YES' ELSE 'NO' END);

  SELECT COUNT(*) INTO v_count FROM session_privs WHERE privilege = 'CREATE TABLE';
  DBMS_OUTPUT.PUT_LINE('MAT_EXPORT_READY:CREATE_TABLE:' || CASE WHEN v_count > 0 THEN 'YES' ELSE 'NO' END);

  SELECT COUNT(*) INTO v_count FROM all_objects
   WHERE owner = 'SYS' AND object_name = 'DBMS_CRYPTO' AND object_type = 'PACKAGE';
  DBMS_OUTPUT.PUT_LINE('MAT_EXPORT_READY:DBMS_CRYPTO:' || CASE WHEN v_count > 0 THEN 'YES' ELSE 'NO' END);
END;
/
EXIT;
`.trim();
}

export interface ExportUserReadiness {
  readonly username: string;
  readonly defaultTablespace: string;
  readonly hasQuota: boolean;
  readonly hasCreateTable: boolean;
  readonly hasDbmsCrypto: boolean;
}

/**
 * Parse buildExportUserReadinessSql's output, or `undefined` if the probe did
 * not report in full.
 *
 * Partial output is deliberately not turned into a partial verdict: the caller
 * distinguishes "the export user is missing a privilege" from "the check itself
 * did not work", and a missing marker means the latter — an older Source view,
 * a `SELECT INTO` that raised, output that never arrived.
 */
export function parseExportUserReadiness(
  stdout: string,
): ExportUserReadiness | undefined {
  const identity = /MAT_EXPORT_USER:(\S+?):(\S+)/.exec(stdout);
  const flag = (name: string): boolean | undefined => {
    const match = new RegExp(`MAT_EXPORT_READY:${name}:(YES|NO)`).exec(stdout);
    return match ? match[1] === 'YES' : undefined;
  };
  const hasQuota = flag('QUOTA');
  const hasCreateTable = flag('CREATE_TABLE');
  const hasDbmsCrypto = flag('DBMS_CRYPTO');
  if (
    !identity ||
    hasQuota === undefined ||
    hasCreateTable === undefined ||
    hasDbmsCrypto === undefined
  ) {
    return undefined;
  }
  return {
    username: identity[1],
    defaultTablespace: identity[2],
    hasQuota,
    hasCreateTable,
    hasDbmsCrypto,
  };
}

// ─── B3: Import (S3 -> EBS, §6.4.1 B3) ──────────────────────────────────────

/** Kick off an S3->EBS download task via rdsadmin_s3_tasks (§6.4.1
 * B3-B). Prints the task id MAT polls with parseRdsTaskId. */
export function buildDownloadFromS3Sql(params: {
  bucketName: string;
  s3Prefix: string;
  directoryName: string;
}): string {
  assertMatches(
    params.bucketName,
    S3_BUCKET_RE,
    'S3 bucket name',
    'a valid S3 bucket name (lowercase letters, digits, . and -)',
  );
  // The prefix is the dump's S3 key, which is also the file name RDS writes into
  // the DIRECTORY, so it is held to the same shape as any other dump name.
  assertFileName(params.s3Prefix, 'S3 prefix');
  assertDirectoryName(params.directoryName);
  return `
${SERVEROUTPUT_HEADER}
DECLARE
  v_task_id VARCHAR2(4000);
BEGIN
  SELECT rdsadmin.rdsadmin_s3_tasks.download_from_s3(
    p_bucket_name    => '${params.bucketName}',
    p_s3_prefix      => '${params.s3Prefix}',
    p_directory_name => '${params.directoryName}')
  INTO v_task_id FROM dual;
  DBMS_OUTPUT.PUT_LINE('MAT_TASK_ID:' || v_task_id);
END;
/
EXIT;
`.trim();
}

/** Poll an rdsadmin_s3_tasks / rdsadmin_file_util task via its status text
 * output file (§6.4.1 B3-B) — SELECT text FROM TABLE(rdsadmin.rds_file_util.read_text_file(...)).
 * Prints a single line MAT parses with parseRdsTaskState. */
export function buildRdsTaskStatusSql(taskId: string): string {
  assertMatches(
    taskId,
    RDS_TASK_ID_RE,
    'rdsadmin task id',
    'the digits-and-hyphens form rdsadmin_s3_tasks returns (e.g. 1785212641337-8)',
  );
  return `
${SERVEROUTPUT_HEADER}
DECLARE
  v_done   BOOLEAN := FALSE;
  v_failed BOOLEAN := FALSE;
  v_line   VARCHAR2(4000);
BEGIN
  -- Scanned line by line, and per-line flags rather than one accumulated
  -- string: the log grows with the number of downloaded objects and would
  -- overflow a VARCHAR2(4000) with ORA-06502 on a multi-file transfer.
  FOR rec IN (
    SELECT text FROM TABLE(rdsadmin.rds_file_util.read_text_file(
      'BDUMP', 'dbtask-${taskId}.log'))
  ) LOOP
    v_line := UPPER(rec.text);
    -- RDS writes "The task finished successfully." — the older
    -- "task completed successfully" wording is kept for other rdsadmin tasks.
    IF INSTR(v_line, 'TASK FINISHED SUCCESSFULLY') > 0
       OR INSTR(v_line, 'TASK COMPLETED SUCCESSFULLY') > 0 THEN
      v_done := TRUE;
    -- Matched on the log's severity tag, not a bare 'ERROR'/'FAILED': those
    -- words appear in ordinary INFO lines (bucket and key names are echoed
    -- verbatim), which would report a healthy transfer as FAILED.
    ELSIF INSTR(v_line, '[ERROR') > 0
       OR INSTR(v_line, 'TASK FAILED') > 0 THEN
      v_failed := TRUE;
    END IF;
  END LOOP;
  IF v_done THEN
    DBMS_OUTPUT.PUT_LINE('MAT_TASK_STATE:SUCCESS');
  ELSIF v_failed THEN
    DBMS_OUTPUT.PUT_LINE('MAT_TASK_STATE:FAILED');
  ELSE
    DBMS_OUTPUT.PUT_LINE('MAT_TASK_STATE:RUNNING');
  END IF;
EXCEPTION
  -- The log file does not exist for the first moments after the task is
  -- submitted; that is normal progress, not a failure.
  WHEN OTHERS THEN
    DBMS_OUTPUT.PUT_LINE('MAT_TASK_STATE:RUNNING');
END;
/
EXIT;
`.trim();
}

export type RdsTaskState = 'RUNNING' | 'SUCCESS' | 'FAILED';

export function parseRdsTaskState(stdout: string): RdsTaskState {
  const match = /MAT_TASK_STATE:(\S+)/.exec(stdout);
  const raw = match?.[1];
  if (raw === 'SUCCESS' || raw === 'FAILED') return raw;
  return 'RUNNING';
}

export function parseRdsTaskId(stdout: string): string | undefined {
  return /MAT_TASK_ID:(\S+)/.exec(stdout)?.[1];
}

/**
 * The `TABLE_EXISTS_ACTION` values DataPump accepts, and what each means for a
 * migration Import (I-8).
 *
 * MAT's default is `SKIP`, which is also DataPump's own default — but stated
 * explicitly rather than left implicit, because "the default" is exactly what
 * made this invisible: MAT was silently relying on the Target being empty
 * without saying so anywhere, and an Import into a non-empty Target reported
 * per-object `ORA-39151`/`ORA-31684` while quietly moving no rows for those
 * tables. A partially-populated Target that reports success is the worst
 * outcome available here, since Phase 9's validation is the only thing left
 * that would catch it.
 *
 * `TRUNCATE` and `REPLACE` are offered because they are what makes a re-run
 * safe, and they are the reason the "Import is not idempotent" note exists.
 * Neither is the default: both destroy Target data, and that has to be an
 * explicit decision, not something MAT infers from a retry.
 */
export type TableExistsAction = 'SKIP' | 'APPEND' | 'TRUNCATE' | 'REPLACE';

/**
 * B3: run the Import job via DBMS_DATAPUMP against the given directory
 * (DATA_PUMP_DIR).
 *
 * Import is NOT idempotent at the default `tableExistsAction: 'SKIP'` — a
 * failed run leaves whatever it managed to load in place, and re-running skips
 * exactly those tables, so the Target ends up silently partial. Recovering
 * means either dropping the Target schema (`DROP USER … CASCADE`) or re-running
 * with `tableExistsAction: 'TRUNCATE'`.
 *
 * `remapSchemas` maps Source owner → Target owner. Migrating into a
 * differently-named schema is otherwise impossible: without `REMAP_SCHEMA` the
 * dump's own owner names are used verbatim, so a Target that has standardised
 * its schema naming cannot be imported into at all (I-8). Both sides are
 * validated as plain Oracle identifiers for the same reason `buildSchemaExprValue`
 * validates: these are operator-editable values interpolated into PL/SQL.
 */
export function buildImportSql(params: {
  jobName: string;
  directoryName: string;
  dumpFileName: string;
  tableExistsAction?: TableExistsAction;
  remapSchemas?: Record<string, string>;
}): string {
  assertJobName(params.jobName);
  assertDirectoryName(params.directoryName);
  assertFileName(params.dumpFileName, 'dump file name');
  const tableExistsAction = params.tableExistsAction ?? 'SKIP';
  // Guarded despite the union type: the type is erased at run time, and this
  // value reaches SET_PARAMETER as a literal like every other interpolation.
  if (!TABLE_EXISTS_ACTIONS.has(tableExistsAction)) {
    throw new Error(
      `Invalid TABLE_EXISTS_ACTION for DataPump Import: '${tableExistsAction}' — expected one of ${[...TABLE_EXISTS_ACTIONS].join(', ')}.`,
    );
  }

  const remapEntries = Object.entries(params.remapSchemas ?? {}).filter(
    // A schema mapped to itself is what REMAP_SCHEMA means by "no remap", and
    // DataPump raises ORA-31655 ("no data or metadata objects selected") on
    // some versions when given one, so they are dropped rather than emitted.
    ([from, to]) => from.toUpperCase() !== to.toUpperCase(),
  );
  const invalidRemap = remapEntries
    .flat()
    .filter((s) => !ORACLE_IDENTIFIER_RE.test(s));
  if (invalidRemap.length > 0) {
    throw new Error(
      `Invalid Oracle schema name(s) in the DataPump Import REMAP_SCHEMA mapping: ${invalidRemap.join(', ')}`,
    );
  }
  const remapCalls = remapEntries
    .map(
      ([from, to]) =>
        `  DBMS_DATAPUMP.METADATA_REMAP(handle => h1, name => 'REMAP_SCHEMA', old_value => '${from.toUpperCase()}', value => '${to.toUpperCase()}');`,
    )
    .join('\n');

  return `
DECLARE
  h1 NUMBER;
BEGIN
  BEGIN
    h1 := DBMS_DATAPUMP.ATTACH('${params.jobName}');
    DBMS_DATAPUMP.STOP_JOB(h1, 1, 0);
  EXCEPTION WHEN OTHERS THEN NULL;
  END;

  h1 := DBMS_DATAPUMP.OPEN(operation => 'IMPORT', job_mode => 'SCHEMA', job_name => '${params.jobName}');
  DBMS_DATAPUMP.ADD_FILE(handle => h1, filename => '${params.dumpFileName}', directory => '${params.directoryName}', filetype => DBMS_DATAPUMP.KU$_FILE_TYPE_DUMP_FILE);
  DBMS_DATAPUMP.ADD_FILE(handle => h1, filename => '${params.jobName}.log', directory => '${params.directoryName}', filetype => DBMS_DATAPUMP.KU$_FILE_TYPE_LOG_FILE);
  -- Stated rather than left to DataPump's default so the Target-state assumption
  -- this Import makes is visible in the log DataPump writes (I-8).
  DBMS_DATAPUMP.SET_PARAMETER(handle => h1, name => 'TABLE_EXISTS_ACTION', value => '${tableExistsAction}');
${remapCalls ? `${remapCalls}\n` : ''}  DBMS_DATAPUMP.START_JOB(h1);
  DBMS_DATAPUMP.DETACH(h1);
END;
/
EXIT;
`.trim();
}

/**
 * Report which of the given schemas already exist on the Target and how many
 * tables each owns, so Import can refuse a Target that is not in the state its
 * `tableExistsAction` assumes (I-8).
 *
 * Checked before Import rather than after, because after is too late: at the
 * default `SKIP`, DataPump reports the collisions as per-object `ORA-39151`
 * warnings and still exits `COMPLETED_WITH_ERRORS`, which MAT deliberately
 * treats as success (those same warnings are routinely benign — see
 * pollImportJob). So a genuinely conflicting Target and a harmless
 * missing-role warning arrive through the same channel, and the conflicting one
 * has to be caught before the job starts to be distinguishable at all.
 *
 * An empty schema (`table_count = 0`) is reported and left for the caller to
 * judge: a `CREATE USER` with no objects is what DataPump wants, not a
 * conflict.
 */
export function buildTargetSchemaStateSql(schemas: string[]): string {
  const invalid = schemas.filter((s) => !ORACLE_IDENTIFIER_RE.test(s));
  if (invalid.length > 0) {
    throw new Error(
      `Invalid Oracle schema name(s) for the Target pre-Import check: ${invalid.join(', ')}`,
    );
  }
  const inList = schemas.map((s) => `'${s.toUpperCase()}'`).join(',');
  return `
${SERVEROUTPUT_HEADER}
BEGIN
  FOR rec IN (
    SELECT u.username,
           (SELECT COUNT(*) FROM all_tables t WHERE t.owner = u.username) AS table_count
    FROM all_users u
    WHERE u.username IN (${inList})
  ) LOOP
    DBMS_OUTPUT.PUT_LINE('MAT_TARGET_SCHEMA:' || rec.username || ':' || rec.table_count);
  END LOOP;
END;
/
EXIT;
`.trim();
}

export interface TargetSchemaState {
  schema: string;
  tableCount: number;
}

export function parseTargetSchemaState(stdout: string): TargetSchemaState[] {
  return [...stdout.matchAll(/MAT_TARGET_SCHEMA:(\S+?):(\d+)/g)].map((m) => ({
    schema: m[1],
    tableCount: Number(m[2]),
  }));
}

/**
 * Read the dump file's own version stamp via DBMS_DATAPUMP.GET_DUMPFILE_INFO,
 * so a failed Import can say *why* instead of surfacing a bare `ORA-39001:
 * invalid argument value` (§6.4.1 B3).
 *
 * ORA-39001 on the dump file's ADD_FILE has several causes that look identical
 * from the outside — a truncated download, a wrong directory object, or a dump
 * written by a Source newer than this Target. GET_DUMPFILE_INFO parses the
 * header without opening a job, which distinguishes them: item 1 is the dump's
 * export version and item 2 its file type. A dump this instance cannot read at
 * all raises ORA-39000/39142 here, which is itself the answer.
 *
 * Diagnostics only — never called on the success path, and every failure mode
 * degrades to a printed marker rather than throwing, since a diagnostic that
 * fails must not replace the original error.
 */
export function buildDumpFileInfoSql(params: {
  directoryName: string;
  dumpFileName: string;
}): string {
  assertDirectoryName(params.directoryName);
  assertFileName(params.dumpFileName, 'dump file name');
  return `
${SERVEROUTPUT_HEADER}
DECLARE
  info_tab  DBMS_DATAPUMP.KU\$_DUMPFILE_INFO;
  file_type NUMBER;
BEGIN
  DBMS_DATAPUMP.GET_DUMPFILE_INFO(
    filename  => '${params.dumpFileName}',
    directory => '${params.directoryName}',
    info_table => info_tab,
    filetype  => file_type);
  DBMS_OUTPUT.PUT_LINE('MAT_DUMP_FILETYPE:' || file_type);
  FOR i IN 1 .. info_tab.COUNT LOOP
    -- Item 1 is the export version; emitted by item number so the parser does
    -- not depend on the row order the view happens to return.
    IF info_tab(i).item_code = 1 THEN
      DBMS_OUTPUT.PUT_LINE('MAT_DUMP_VERSION:' || info_tab(i).value);
    END IF;
  END LOOP;
  DBMS_OUTPUT.PUT_LINE('MAT_DUMP_TARGET_VERSION:' || DBMS_DB_VERSION.VERSION);
EXCEPTION WHEN OTHERS THEN
  DBMS_OUTPUT.PUT_LINE('MAT_DUMP_INFO_ERROR:' || SUBSTR(SQLERRM, 1, 200));
  DBMS_OUTPUT.PUT_LINE('MAT_DUMP_TARGET_VERSION:' || DBMS_DB_VERSION.VERSION);
END;
/
EXIT;
`.trim();
}

export interface DumpFileInfo {
  /** The dump's export version, e.g. `23.06.00.00.00`. */
  dumpVersion?: string;
  /** The Target's Oracle major version, e.g. 19. */
  targetMajorVersion?: number;
  /** Set when GET_DUMPFILE_INFO itself could not read the header. */
  error?: string;
}

export function parseDumpFileInfo(stdout: string): DumpFileInfo {
  const major = /MAT_DUMP_TARGET_VERSION:(\d+)/.exec(stdout)?.[1];
  return {
    dumpVersion: /MAT_DUMP_VERSION:(\S+)/.exec(stdout)?.[1],
    targetMajorVersion: major ? Number(major) : undefined,
    error: /MAT_DUMP_INFO_ERROR:(.+)/.exec(stdout)?.[1]?.trim(),
  };
}

/**
 * Turn a dump-header reading into an operator-actionable explanation, or
 * undefined when the header does not explain the failure (so the caller keeps
 * the original Oracle error rather than replacing it with a guess).
 *
 * The comparison is on the major version alone: DataPump's compatibility rule
 * is "the writing version must not exceed the reading version", and the RU/RUR
 * components RDS appends (`19.0.0.0.ru-2026-04...`) never affect it.
 */
export function explainDumpVersionMismatch(
  info: DumpFileInfo,
): string | undefined {
  if (!info.dumpVersion || info.targetMajorVersion === undefined)
    return undefined;
  const dumpMajor = Number(info.dumpVersion.split('.')[0]);
  if (!Number.isFinite(dumpMajor) || dumpMajor <= info.targetMajorVersion) {
    return undefined;
  }
  return `the dump file was written by Oracle ${info.dumpVersion} but this Target is ${info.targetMajorVersion}c, and a DataPump dump can only be imported into a version at or above the one that wrote it. Re-run the Export with the Target's version (a1DataPumpExport does this from the inventory's recTargetVersion) and upload the new .dmp.`;
}

/** Best-effort cleanup of the .dmp after a successful Import (§6.4.1 B3). */
export function buildFremoveSql(
  dumpFileName: string,
  directoryName = 'DATA_PUMP_DIR',
): string {
  // The strictest of these to get wrong: FREMOVE deletes, and this block
  // swallows every exception, so a name that escaped the DIRECTORY would remove
  // the wrong file silently.
  assertFileName(dumpFileName, 'dump file name');
  assertDirectoryName(directoryName);
  // Never raises, so a caller that does not care may ignore it; one that does
  // reads the outcome with parseFremoveOutcome.
  return `
${SERVEROUTPUT_HEADER}
DECLARE
  v_exists BOOLEAN;
  v_length NUMBER;
  v_block NUMBER;
BEGIN
  UTL_FILE.FGETATTR('${directoryName}', '${dumpFileName}', v_exists, v_length, v_block);
  IF NOT v_exists THEN
    DBMS_OUTPUT.PUT_LINE('MAT_FREMOVE:ABSENT');
  ELSE
    UTL_FILE.FREMOVE('${directoryName}', '${dumpFileName}');
    DBMS_OUTPUT.PUT_LINE('MAT_FREMOVE:REMOVED');
  END IF;
EXCEPTION WHEN OTHERS THEN
  DBMS_OUTPUT.PUT_LINE('MAT_FREMOVE:FAILED:' || SQLERRM);
END;
/
EXIT;
`.trim();
}

/**
 * What buildFremoveSql reported. `failed` also covers output with no marker
 * at all — a login that failed before the block ran, for one.
 */
export function parseFremoveOutcome(
  stdout: string,
): { outcome: 'removed' | 'absent' } | { outcome: 'failed'; reason: string } {
  const match = /MAT_FREMOVE:(REMOVED|ABSENT|FAILED:?(.*))/.exec(stdout);
  if (match?.[1] === 'REMOVED') return { outcome: 'removed' };
  if (match?.[1] === 'ABSENT') return { outcome: 'absent' };
  const oracleError = /(ORA-\d{5}|SP2-\d{4})[^\n]*/.exec(stdout)?.[0];
  return {
    outcome: 'failed',
    reason: match?.[2]?.trim() || oracleError || 'sqlplus reported no outcome',
  };
}

// ─── Path B: the FLASHBACK_SCN the shared Export is pinned to (§6.4.1 B1) ──

/** Read the Source's current SCN before Export (Hybrid mode, §6.4.1 B1) —
 * this becomes both the Export's FLASHBACK_SCN (a consistent snapshot) and
 * the DMS CdcStartPosition (§6.4.1 C2), so CDC picks up exactly where the
 * Export's snapshot left off with no gap or overlap. */
export function buildQueryCurrentScnSql(): string {
  return `
${SERVEROUTPUT_HEADER}
DECLARE
  v_scn NUMBER;
BEGIN
  SELECT CURRENT_SCN INTO v_scn FROM V\$DATABASE;
  DBMS_OUTPUT.PUT_LINE('MAT_SCN:' || v_scn);
END;
/
EXIT;
`.trim();
}

export function parseScnFromOutput(stdout: string): string | undefined {
  return /MAT_SCN:(\d+)/.exec(stdout)?.[1];
}
