/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { describe, it, expect } from 'vitest';
import {
  buildComputeSha256Sql,
  buildDownloadFromS3Sql,
  buildDumpFileInfoSql,
  buildDumpFileName,
  buildExportSql,
  buildExportUserReadinessSql,
  buildFremoveSql,
  buildJobPresenceSql,
  parseJobPresence,
  buildImportSql,
  buildJobName,
  buildQueryCurrentScnSql,
  buildRdsTaskStatusSql,
  buildReadExportLogSql,
  buildReadImportErrorsSql,
  buildReadImportLogSql,
  buildStatusCheckSql,
  buildStopJobSql,
  buildTargetSchemaStateSql,
  explainDumpVersionMismatch,
  parseDumpFileInfo,
  parseExportUserReadiness,
  parseImportErrors,
  parseJobState,
  parseJobWorkers,
  parseRdsTaskId,
  parseRdsTaskState,
  parseScnFromOutput,
  parseSha256FromOutput,
  parseTargetSchemaState,
} from './datapump-plsql-templates.js';

describe('parseJobState', () => {
  it('parses a known state', () => {
    expect(parseJobState('some log\nMAT_JOB_STATE:COMPLETED\n')).toBe(
      'COMPLETED',
    );
    expect(parseJobState('MAT_JOB_STATE:EXECUTING')).toBe('EXECUTING');
    expect(parseJobState('MAT_JOB_STATE:STOPPED')).toBe('STOPPED');
    expect(parseJobState('MAT_JOB_STATE:NOT RUNNING')).toBe('NOT RUNNING');
    expect(parseJobState('MAT_JOB_STATE:IDLING')).toBe('IDLING');
  });

  it('falls back to UNDEFINED when the marker is absent or unrecognized', () => {
    expect(parseJobState('no marker here')).toBe('UNDEFINED');
    expect(parseJobState('MAT_JOB_STATE:WEIRD')).toBe('UNDEFINED');
  });
});

describe('parseJobWorkers', () => {
  it('subtracts the attached sessions from the Data Pump sessions', () => {
    expect(
      parseJobWorkers('MAT_JOB_STATE:EXECUTING\nMAT_JOB_SESSIONS:3,1'),
    ).toBe(2);
    expect(parseJobWorkers('MAT_JOB_STATE:IDLING\nMAT_JOB_SESSIONS:2,1')).toBe(
      1,
    );
  });

  it('is undefined when the counts were not printed', () => {
    expect(parseJobWorkers('MAT_JOB_STATE:IDLING')).toBeUndefined();
  });
});

describe('parseSha256FromOutput', () => {
  it('extracts the hex digest', () => {
    expect(parseSha256FromOutput('MAT_SHA256:ABCDEF0123456789')).toBe(
      'ABCDEF0123456789',
    );
  });

  it('returns undefined when the marker is absent', () => {
    expect(parseSha256FromOutput('no marker')).toBeUndefined();
  });
});

describe('parseRdsTaskState', () => {
  it('parses SUCCESS and FAILED', () => {
    expect(parseRdsTaskState('MAT_TASK_STATE:SUCCESS')).toBe('SUCCESS');
    expect(parseRdsTaskState('MAT_TASK_STATE:FAILED')).toBe('FAILED');
  });

  it('defaults to RUNNING for anything else', () => {
    expect(parseRdsTaskState('MAT_TASK_STATE:RUNNING')).toBe('RUNNING');
    expect(parseRdsTaskState('no marker')).toBe('RUNNING');
  });
});

describe('parseRdsTaskId', () => {
  it('extracts the task id', () => {
    expect(parseRdsTaskId('MAT_TASK_ID:12345')).toBe('12345');
  });

  it('returns undefined when the marker is absent', () => {
    expect(parseRdsTaskId('no marker')).toBeUndefined();
  });
});

describe('SQL builders', () => {
  it('buildExportSql embeds the job name, schema list, and dump file name', () => {
    const sql = buildExportSql({
      jobName: 'mat-export-1',
      schemas: ['SCHEMA1', 'SCHEMA2'],
      dumpFileName: 'export.dmp',
    });
    expect(sql).toContain("job_name => 'mat-export-1'");
    // SCHEMA_EXPR's value is a PL/SQL string literal, so the schema names
    // inside it carry doubled quotes — single quotes would end the literal
    // early and the block would not compile (ORA-06550).
    expect(sql).toContain("value => 'IN (''SCHEMA1'',''SCHEMA2'')'");
    expect(sql).toContain("filename => 'export.dmp'");
    // The prior run's .dmp outlives its job, so a re-run has to be allowed to
    // overwrite it — without reusefile ADD_FILE raises ORA-31641.
    expect(sql).toContain(
      "filename => 'export.dmp', directory => 'DATA_PUMP_DIR', filetype => DBMS_DATAPUMP.KU$_FILE_TYPE_DUMP_FILE, reusefile => 1",
    );
  });

  // A dump written by a newer Source is unreadable by an older Target, and the
  // resulting ORA-39001 surfaces one task later at Import — after the dump has
  // been produced, hashed, and uploaded. Verified against a real 23.26 Source:
  // `version => '19.0.0'` is accepted, and the emitted dump header changes from
  // 23.06.00.00.00 accordingly.
  it('buildExportSql downgrades the dump format to the target version', () => {
    const sql = buildExportSql({
      jobName: 'mat-export-1',
      schemas: ['SCHEMA1'],
      dumpFileName: 'export.dmp',
      targetVersion: 19,
    });
    expect(sql).toContain('version => v_version');
    expect(sql).toContain("v_version VARCHAR2(30) := 'COMPATIBLE'");
    // The Source/Target comparison happens in PL/SQL, not TypeScript: the
    // inventory's dbEngineVersion is operator-editable and a stale value would
    // silently produce an unreadable dump.
    expect(sql).toContain('IF DBMS_DB_VERSION.VERSION > 19 THEN');
    expect(sql).toContain("v_version := '19.0.0'");
  });

  it('buildExportSql omits the version clause when no target version is given', () => {
    const sql = buildExportSql({
      jobName: 'mat-export-1',
      schemas: ['SCHEMA1'],
      dumpFileName: 'export.dmp',
    });
    expect(sql).not.toContain('v_version');
    expect(sql).not.toContain('DBMS_DB_VERSION');
    expect(sql).toContain("job_name => 'mat-export-1');");
  });

  it('buildExportSql omits FLASHBACK_SCN when no SCN is given (Path A)', () => {
    // Path A's Export goes through this same builder, and pinning it to a
    // flashback point it never asked for would expose a long-running Export to
    // ORA-01555 for no benefit — Path A quiesces the Source instead.
    const sql = buildExportSql({
      jobName: 'mat-export-1',
      schemas: ['SCHEMA1'],
      dumpFileName: 'export.dmp',
    });
    expect(sql).not.toContain('FLASHBACK_SCN');
  });

  it('buildExportSql rejects a non-integer or impossible target version', () => {
    const base = {
      jobName: 'mat-export-1',
      schemas: ['SCHEMA1'],
      dumpFileName: 'export.dmp',
    };
    expect(() => buildExportSql({ ...base, targetVersion: 19.5 })).toThrow(
      /expected an integer Oracle major version/,
    );
    expect(() => buildExportSql({ ...base, targetVersion: 0 })).toThrow(
      /expected an integer Oracle major version/,
    );
  });

  it('buildExportSql combines the version clause with FLASHBACK_SCN (Path B)', () => {
    const sql = buildExportSql({
      jobName: 'mat-export-1',
      schemas: ['SCHEMA1'],
      dumpFileName: 'export.dmp',
      flashbackScn: '123',
      targetVersion: 19,
    });
    expect(sql).toContain('version => v_version');
    expect(sql).toContain('IF DBMS_DB_VERSION.VERSION > 19 THEN');
    // The version clause must not displace FLASHBACK_SCN. These were two
    // separate builders until the paths were merged, so no test ever asked one
    // block to carry both.
    expect(sql).toContain("name => 'FLASHBACK_SCN', value => 123");
  });

  it('buildExportSql rejects an empty schema list and non-identifier names', () => {
    const base = { jobName: 'mat-export-1', dumpFileName: 'export.dmp' };
    expect(() => buildExportSql({ ...base, schemas: [] })).toThrow(
      /at least one/,
    );
    // migrationSchemas is operator-editable, so a quote-bearing name must be
    // rejected rather than escaped into a filter that matches nothing.
    expect(() =>
      buildExportSql({ ...base, schemas: ["X') OR ('1'='1"] }),
    ).toThrow(/Invalid Oracle schema name/);
  });

  it('buildStatusCheckSql embeds the job name', () => {
    expect(buildStatusCheckSql('mat-export-1')).toContain(
      "ATTACH('mat-export-1')",
    );
  });

  it('buildStatusCheckSql prints the session counts parseJobWorkers reads', () => {
    const sql = buildStatusCheckSql('mat-export-1');
    expect(sql).toContain(
      "FROM user_datapump_jobs WHERE job_name = 'mat-export-1'",
    );
    expect(sql).toContain("'MAT_JOB_SESSIONS:'");
  });

  it('buildStopJobSql stops the job immediately without keeping its master table', () => {
    const sql = buildStopJobSql('mat-export-1');
    expect(sql).toContain("ATTACH('mat-export-1')");
    expect(sql).toContain('DBMS_DATAPUMP.STOP_JOB(h1, 1, 0)');
    expect(() => buildStopJobSql("x'); DROP TABLE t; --")).toThrow();
  });

  it('buildComputeSha256Sql embeds the dump file name', () => {
    expect(buildComputeSha256Sql('export.dmp')).toContain(
      "BFILENAME('DATA_PUMP_DIR', 'export.dmp')",
    );
  });

  it('buildDownloadFromS3Sql embeds the bucket, prefix, and directory', () => {
    const sql = buildDownloadFromS3Sql({
      bucketName: 'my-bucket',
      s3Prefix: 'export.dmp',
      directoryName: 'DATA_PUMP_DIR',
    });
    expect(sql).toContain("p_bucket_name    => 'my-bucket'");
    expect(sql).toContain("p_s3_prefix      => 'export.dmp'");
    expect(sql).toContain("p_directory_name => 'DATA_PUMP_DIR'");
  });

  it('buildRdsTaskStatusSql embeds the task id in the log file name', () => {
    expect(buildRdsTaskStatusSql('12345')).toContain('dbtask-12345.log');
  });

  // Verified against a real dbtask log from an ap-southeast-2 RDS for Oracle
  // 19c download_from_s3 run. Matching the wrong phrase leaves pollRdsTask
  // reporting RUNNING until the 1-hour window expires, even though the
  // download finished in under a second.
  it('buildRdsTaskStatusSql matches the success wording RDS actually writes', () => {
    const sql = buildRdsTaskStatusSql('1785212641337-8');
    expect(sql).toContain('TASK FINISHED SUCCESSFULLY');
    // Case-folded before comparison, so the check must not depend on the
    // log's own capitalisation.
    expect(sql).toContain('UPPER(rec.text)');
  });

  it('buildRdsTaskStatusSql does not treat bucket/key names as failures', () => {
    const sql = buildRdsTaskStatusSql('1');
    // INFO lines echo the bucket and key verbatim, so a bare 'ERROR'/'FAILED'
    // substring test would flag a healthy transfer whose bucket name happens
    // to contain either word.
    expect(sql).not.toMatch(/INSTR\(v_line, 'ERROR'\)/);
    expect(sql).not.toMatch(/INSTR\(v_line, 'FAILED'\)/);
    expect(sql).toContain("INSTR(v_line, '[ERROR')");
  });

  it('buildRdsTaskStatusSql reports RUNNING before the log file exists', () => {
    // read_text_file raises if dbtask-<id>.log is not yet written; that is
    // normal right after submission and must not abort the poll.
    expect(buildRdsTaskStatusSql('1')).toMatch(
      /EXCEPTION[\s\S]*WHEN OTHERS THEN[\s\S]*MAT_TASK_STATE:RUNNING/,
    );
  });

  it('buildImportSql embeds the job name, directory, and dump file name', () => {
    const sql = buildImportSql({
      jobName: 'mat-import-1',
      directoryName: 'DATA_PUMP_DIR',
      dumpFileName: 'export.dmp',
    });
    expect(sql).toContain("job_name => 'mat-import-1'");
    expect(sql).toContain("directory => 'DATA_PUMP_DIR'");
    expect(sql).toContain("filename => 'export.dmp'");
  });

  // I-8: SKIP is DataPump's own default, but leaving it implicit is what made
  // the "Target must be empty" assumption invisible — it appears nowhere in the
  // log DataPump writes.
  it('buildImportSql states TABLE_EXISTS_ACTION even at the default', () => {
    const sql = buildImportSql({
      jobName: 'mat-import-1',
      directoryName: 'DATA_PUMP_DIR',
      dumpFileName: 'export.dmp',
    });
    expect(sql).toContain("name => 'TABLE_EXISTS_ACTION', value => 'SKIP'");
    expect(sql).not.toContain('METADATA_REMAP');
  });

  it('buildImportSql carries a non-default TABLE_EXISTS_ACTION through', () => {
    const sql = buildImportSql({
      jobName: 'mat-import-1',
      directoryName: 'DATA_PUMP_DIR',
      dumpFileName: 'export.dmp',
      tableExistsAction: 'TRUNCATE',
    });
    expect(sql).toContain("name => 'TABLE_EXISTS_ACTION', value => 'TRUNCATE'");
  });

  it('buildImportSql emits one REMAP_SCHEMA per renamed schema, uppercased', () => {
    const sql = buildImportSql({
      jobName: 'mat-import-1',
      directoryName: 'DATA_PUMP_DIR',
      dumpFileName: 'export.dmp',
      remapSchemas: { matschema: 'app_data', OTHER: 'OTHER2' },
    });
    expect(sql).toContain(
      "name => 'REMAP_SCHEMA', old_value => 'MATSCHEMA', value => 'APP_DATA'",
    );
    expect(sql).toContain(
      "name => 'REMAP_SCHEMA', old_value => 'OTHER', value => 'OTHER2'",
    );
    // The remaps have to be set on the handle before the job runs.
    expect(sql.indexOf('METADATA_REMAP')).toBeLessThan(
      sql.indexOf('START_JOB'),
    );
  });

  // A self-map is REMAP_SCHEMA's way of saying "no remap", and some versions
  // answer it with ORA-31655 instead of a no-op.
  it('buildImportSql drops a schema mapped to itself', () => {
    const sql = buildImportSql({
      jobName: 'mat-import-1',
      directoryName: 'DATA_PUMP_DIR',
      dumpFileName: 'export.dmp',
      remapSchemas: { MATSCHEMA: 'matschema' },
    });
    expect(sql).not.toContain('METADATA_REMAP');
  });

  it('buildImportSql rejects a remap side that is not a plain identifier', () => {
    expect(() =>
      buildImportSql({
        jobName: 'mat-import-1',
        directoryName: 'DATA_PUMP_DIR',
        dumpFileName: 'export.dmp',
        remapSchemas: { MATSCHEMA: "BAD'; DROP USER X CASCADE--" },
      }),
    ).toThrow(/Invalid Oracle schema name/);
  });

  it('buildTargetSchemaStateSql reports every named schema with its table count', () => {
    const sql = buildTargetSchemaStateSql(['matschema', 'MATSCHEMA2']);
    expect(sql).toContain("u.username IN ('MATSCHEMA','MATSCHEMA2')");
    // all_users, not all_tables, drives the loop: a schema that exists with no
    // tables has to be reported as 0 rather than not reported at all.
    expect(sql).toContain('FROM all_users u');
    expect(sql).toContain("'MAT_TARGET_SCHEMA:' || rec.username");
  });

  it('buildTargetSchemaStateSql rejects a non-identifier schema name', () => {
    expect(() => buildTargetSchemaStateSql(["X'; DROP"])).toThrow(
      /Invalid Oracle schema name/,
    );
  });

  it('buildReadImportLogSql reads via rds_file_util, line by line', () => {
    const sql = buildReadImportLogSql({
      directoryName: 'DATA_PUMP_DIR',
      logFileName: 'mat-import-1.log',
    });
    // On RDS the log lives in the managed DATA_PUMP_DIR, which
    // DBMS_LOB.FILEOPEN cannot reach — unlike the Source-side Export log.
    expect(sql).toContain('rdsadmin.rds_file_util.read_text_file');
    expect(sql).toContain("'DATA_PUMP_DIR', 'mat-import-1.log'");
    expect(sql).not.toContain('BFILENAME');
    // Per-line flags: an Import log has a line per object type plus one per
    // table, which overflows VARCHAR2(4000) if accumulated.
    expect(sql).toContain('v_line := UPPER(rec.text)');
    expect(sql).toContain("INSTR(v_line, 'SUCCESSFULLY COMPLETED')");
    expect(sql).toContain("INSTR(v_line, 'COMPLETED WITH')");
    expect(sql).toMatch(/EXCEPTION WHEN OTHERS THEN[\s\S]*NO_LOG/);
  });

  it('buildReadImportErrorsSql collects ORA- lines with a cap', () => {
    const sql = buildReadImportErrorsSql({
      directoryName: 'DATA_PUMP_DIR',
      logFileName: 'mat-import-1.log',
    });
    expect(sql).toContain("INSTR(text, 'ORA-') > 0");
    // A schema-wide problem repeats the same code per object; the log itself
    // stays on the instance for the full picture.
    expect(sql).toContain('EXIT WHEN v_count >= 20');
  });

  // sqlplus wraps DBMS_OUTPUT at its default 80 columns and eats the character
  // it breaks on, so any marker longer than that reaches the single-line
  // MAT_*:(.+) parsers truncated — silently, with no error to notice. Measured:
  // "ORA-01924: role 'DB_DEVELOPER_ROLE' not granted or does not exist" arrived
  // as "...or does". Every DBMS_OUTPUT-reporting builder must widen the line.
  it.each([
    ['buildStatusCheckSql', buildStatusCheckSql('mat-import-1')],
    [
      'buildReadImportLogSql',
      buildReadImportLogSql({
        directoryName: 'DATA_PUMP_DIR',
        logFileName: 'mat-import-1.log',
      }),
    ],
    [
      'buildReadImportErrorsSql',
      buildReadImportErrorsSql({
        directoryName: 'DATA_PUMP_DIR',
        logFileName: 'mat-import-1.log',
      }),
    ],
    ['buildReadExportLogSql', buildReadExportLogSql('mat-export-1.log')],
    ['buildComputeSha256Sql', buildComputeSha256Sql('export.dmp')],
    [
      'buildDownloadFromS3Sql',
      buildDownloadFromS3Sql({
        bucketName: 'my-bucket',
        s3Prefix: 'export.dmp',
        directoryName: 'DATA_PUMP_DIR',
      }),
    ],
    ['buildRdsTaskStatusSql', buildRdsTaskStatusSql('1')],
    [
      'buildDumpFileInfoSql',
      buildDumpFileInfoSql({
        directoryName: 'DATA_PUMP_DIR',
        dumpFileName: 'export.dmp',
      }),
    ],
    ['buildQueryCurrentScnSql', buildQueryCurrentScnSql()],
  ])('%s widens LINESIZE so long markers are not truncated', (_name, sql) => {
    expect(sql).toContain('SET SERVEROUTPUT ON');
    expect(sql).toContain('SET LINESIZE 32767');
  });

  it('buildDumpFileInfoSql reads the header without opening a job', () => {
    const sql = buildDumpFileInfoSql({
      directoryName: 'DATA_PUMP_DIR',
      dumpFileName: 'export.dmp',
    });
    expect(sql).toContain('DBMS_DATAPUMP.GET_DUMPFILE_INFO');
    expect(sql).toContain("filename  => 'export.dmp'");
    expect(sql).toContain("directory => 'DATA_PUMP_DIR'");
    // Selected by item_code rather than row position — the view's ordering is
    // not part of its contract.
    expect(sql).toContain('item_code = 1');
    // A diagnostic that throws would replace the very error it explains.
    expect(sql).toMatch(/EXCEPTION WHEN OTHERS THEN[\s\S]*MAT_DUMP_INFO_ERROR/);
    // The Target's version is reported even when the header cannot be read, so
    // the operator still learns what they are importing into.
    expect(sql.match(/MAT_DUMP_TARGET_VERSION/g)?.length).toBe(2);
  });

  it('buildFremoveSql embeds the directory and file name, defaulting to DATA_PUMP_DIR', () => {
    expect(buildFremoveSql('export.dmp')).toContain(
      "FREMOVE('DATA_PUMP_DIR', 'export.dmp')",
    );
    expect(buildFremoveSql('export.dmp', 'OTHER_DIR')).toContain(
      "FREMOVE('OTHER_DIR', 'export.dmp')",
    );
  });

  it('buildQueryCurrentScnSql queries V$DATABASE.CURRENT_SCN', () => {
    expect(buildQueryCurrentScnSql()).toContain(
      'SELECT CURRENT_SCN INTO v_scn FROM V$DATABASE',
    );
  });

  it('buildExportSql embeds the job name, schema list, dump file name, and FLASHBACK_SCN', () => {
    const sql = buildExportSql({
      jobName: 'mat-export-1',
      schemas: ['SCHEMA1'],
      dumpFileName: 'export.dmp',
      flashbackScn: '123456789',
    });
    expect(sql).toContain("job_name => 'mat-export-1'");
    expect(sql).toContain("value => 'IN (''SCHEMA1'')'");
    expect(sql).toContain("filename => 'export.dmp'");
    expect(sql).toContain('reusefile => 1');
    expect(sql).toContain("name => 'FLASHBACK_SCN', value => 123456789");
  });
});

describe('parseImportErrors', () => {
  it('extracts each marked error line', () => {
    // The exact pair a 19c Target logs for a 23c dump's ROLE_GRANT.
    expect(
      parseImportErrors(
        'MAT_IMPORT_ERROR:ORA-39083: Object type ROLE_GRANT failed to create with error:\n' +
          "MAT_IMPORT_ERROR:ORA-01924: role 'DB_DEVELOPER_ROLE' not granted or does not exist\n",
      ),
    ).toEqual([
      'ORA-39083: Object type ROLE_GRANT failed to create with error:',
      "ORA-01924: role 'DB_DEVELOPER_ROLE' not granted or does not exist",
    ]);
  });

  it('returns an empty list for a clean log', () => {
    expect(parseImportErrors('no markers here')).toEqual([]);
  });
});

describe('parseDumpFileInfo / explainDumpVersionMismatch', () => {
  // The exact stamp read from the real .dmp this E2E produced: a 23.26 Source
  // exporting with no VERSION parameter writes 23.06.00.00.00.
  const stdout =
    'MAT_DUMP_FILETYPE:1\nMAT_DUMP_VERSION:23.06.00.00.00\nMAT_DUMP_TARGET_VERSION:19\n';

  it('extracts the dump and target versions', () => {
    expect(parseDumpFileInfo(stdout)).toEqual({
      dumpVersion: '23.06.00.00.00',
      targetMajorVersion: 19,
      error: undefined,
    });
  });

  it('explains a newer-than-target dump', () => {
    const msg = explainDumpVersionMismatch(parseDumpFileInfo(stdout));
    expect(msg).toContain('23.06.00.00.00');
    expect(msg).toContain('19c');
    expect(msg).toMatch(/at or above/);
  });

  it('stays silent when the dump is readable, so the real error survives', () => {
    // RDS reports 19 for a 19.0.0.0.ru-2026-04 instance; the RU/RUR suffix
    // never affects DataPump compatibility, so an equal major version is fine.
    expect(
      explainDumpVersionMismatch({
        dumpVersion: '19.00.00.00.00',
        targetMajorVersion: 19,
      }),
    ).toBeUndefined();
    expect(
      explainDumpVersionMismatch({
        dumpVersion: '12.02.00.00.00',
        targetMajorVersion: 19,
      }),
    ).toBeUndefined();
  });

  it('stays silent when the header could not be read at all', () => {
    const failed = parseDumpFileInfo(
      'MAT_DUMP_INFO_ERROR:ORA-39001: invalid argument value\nMAT_DUMP_TARGET_VERSION:19\n',
    );
    expect(failed.error).toContain('ORA-39001');
    expect(failed.dumpVersion).toBeUndefined();
    // No version to compare — the caller must keep the original Oracle error
    // rather than substitute a guess.
    expect(explainDumpVersionMismatch(failed)).toBeUndefined();
  });
});

describe('parseScnFromOutput', () => {
  it('extracts the SCN', () => {
    expect(parseScnFromOutput('MAT_SCN:123456789')).toBe('123456789');
  });

  it('returns undefined when the marker is absent', () => {
    expect(parseScnFromOutput('no marker')).toBeUndefined();
  });
});

describe('parseTargetSchemaState', () => {
  it('reads every schema line with its table count', () => {
    expect(
      parseTargetSchemaState(
        'MAT_TARGET_SCHEMA:MATSCHEMA:42\nMAT_TARGET_SCHEMA:MATSCHEMA2:0\n',
      ),
    ).toEqual([
      { schema: 'MATSCHEMA', tableCount: 42 },
      { schema: 'MATSCHEMA2', tableCount: 0 },
    ]);
  });

  // A schema absent from the output does not exist on the Target, which is the
  // clean case — not something to infer a count for.
  it('returns nothing when no schema exists on the Target', () => {
    expect(
      parseTargetSchemaState('PL/SQL procedure successfully completed.'),
    ).toEqual([]);
  });
});

describe('buildExportUserReadinessSql / parseExportUserReadiness', () => {
  it('reports the user, its default tablespace, and every flag', () => {
    expect(
      parseExportUserReadiness(
        [
          'MAT_EXPORT_USER:MAT_EXPORT:USERS',
          'MAT_EXPORT_READY:QUOTA:NO',
          'MAT_EXPORT_READY:CREATE_TABLE:YES',
          'MAT_EXPORT_READY:DBMS_CRYPTO:NO',
        ].join('\n'),
      ),
    ).toEqual({
      username: 'MAT_EXPORT',
      defaultTablespace: 'USERS',
      hasQuota: false,
      hasCreateTable: true,
      hasDbmsCrypto: false,
    });
  });

  // A missing marker means the check did not work, which the caller treats
  // differently from a missing privilege — so it must not read as `false`.
  it('returns undefined when any marker is absent', () => {
    expect(
      parseExportUserReadiness('PL/SQL procedure successfully completed.'),
    ).toBeUndefined();
    expect(
      parseExportUserReadiness(
        [
          'MAT_EXPORT_USER:MAT_EXPORT:USERS',
          'MAT_EXPORT_READY:QUOTA:YES',
          'MAT_EXPORT_READY:CREATE_TABLE:YES',
        ].join('\n'),
      ),
    ).toBeUndefined();
  });

  it('checks the quota against the session, not only against user_ts_quotas', () => {
    const sql = buildExportUserReadinessSql();
    // UNLIMITED TABLESPACE leaves no user_ts_quotas row at all, and MAT's own
    // guidance hands these privileges out through DATAPUMP_EXP_FULL_DATABASE —
    // so both have to be read from session_privs.
    expect(sql).toContain("privilege = 'UNLIMITED TABLESPACE'");
    expect(sql).toContain("privilege = 'CREATE TABLE'");
    expect(sql).toContain('user_ts_quotas');
    expect(sql).toContain('max_bytes = -1');
    // Read as the connected user; nothing here needs SYS.
    expect(sql).toContain('FROM user_users');
    expect(sql).not.toContain('dba_users');
  });

  it('sets LINESIZE so no marker is lost to sqlplus wrapping', () => {
    expect(buildExportUserReadinessSql()).toContain('SET LINESIZE 32767');
  });
});

// ─── Interpolation guards ───────────────────────────────────────────────────
//
// Every builder here interpolates its arguments into single-quoted PL/SQL
// literals in blocks that run as the RDS master user on the Target and as a
// DATAPUMP_EXP_FULL_DATABASE holder on the Source. A quote closes the literal
// and the remainder is parsed as PL/SQL, so a value carrying one is arbitrary
// code execution at those privileges — reachable because `dumpFileName` derives
// from `dbIdentifier`, which is `z.string().min(1)` inventory data an operator
// edits in Review Inventory or imports from a CSV.

describe('buildDumpFileName', () => {
  it('builds the <db-identifier>-<migration-id>.dmp name', () => {
    expect(buildDumpFileName('FREEPDB1', 'abc-123')).toBe(
      'FREEPDB1-abc-123.dmp',
    );
  });

  // The message names the inventory field rather than the assembled .dmp name:
  // the identifier is the only part an operator can correct.
  it('rejects a Database Identifier that would break out of the literal', () => {
    expect(() => buildDumpFileName("x'||CHR(39)||'", 'm-1')).toThrow(
      /Database Identifier/,
    );
    expect(() => buildDumpFileName("x' OR '1'='1", 'm-1')).toThrow(
      /Review Inventory/,
    );
  });

  it('rejects a Database Identifier holding a path separator', () => {
    expect(() => buildDumpFileName('../../etc/passwd', 'm-1')).toThrow(
      /Database Identifier/,
    );
    expect(() => buildDumpFileName('a/b', 'm-1')).toThrow(
      /Database Identifier/,
    );
  });

  it('accepts the identifier shapes real inventories carry', () => {
    expect(() => buildDumpFileName('ORCL_PROD', 'm-1')).not.toThrow();
    expect(() => buildDumpFileName('db.prod-01', 'm-1')).not.toThrow();
  });
});

describe('PL/SQL literal injection guards', () => {
  const QUOTE = "x'||CHR(39)||'";
  const GOOD = {
    jobName: 'mat-import-1',
    directoryName: 'DATA_PUMP_DIR',
    dumpFileName: 'export.dmp',
    logFileName: 'mat-import-1.log',
  };

  it('rejects a quoted job name', () => {
    expect(() => buildStatusCheckSql(QUOTE)).toThrow(/Invalid job name/);
    expect(() =>
      buildExportSql({
        jobName: QUOTE,
        schemas: ['MATSCHEMA'],
        dumpFileName: 'export.dmp',
      }),
    ).toThrow(/Invalid job name/);
    expect(() => buildImportSql({ ...GOOD, jobName: QUOTE })).toThrow(
      /Invalid job name/,
    );
  });

  it('rejects a quoted dump file name in every builder that names the dump', () => {
    expect(() => buildComputeSha256Sql(QUOTE)).toThrow(
      /Invalid dump file name/,
    );
    expect(() => buildFremoveSql(QUOTE)).toThrow(/Invalid dump file name/);
    expect(() =>
      buildDumpFileInfoSql({
        directoryName: 'DATA_PUMP_DIR',
        dumpFileName: QUOTE,
      }),
    ).toThrow(/Invalid dump file name/);
    expect(() => buildImportSql({ ...GOOD, dumpFileName: QUOTE })).toThrow(
      /Invalid dump file name/,
    );
    expect(() =>
      buildExportSql({
        jobName: 'mat-export-1',
        schemas: ['MATSCHEMA'],
        dumpFileName: QUOTE,
      }),
    ).toThrow(/Invalid dump file name/);
  });

  // FREMOVE deletes and the block swallows every exception, so a name that
  // resolved outside the DIRECTORY would remove the wrong file in silence.
  it('rejects a path separator in a file name', () => {
    expect(() => buildFremoveSql('../../oradata/system01.dbf')).toThrow(
      /no path separator/,
    );
    expect(() => buildComputeSha256Sql('sub/dir/export.dmp')).toThrow(
      /no path separator/,
    );
    expect(() => buildReadExportLogSql('/etc/passwd')).toThrow(
      /no path separator/,
    );
  });

  it('rejects a quoted directory object name', () => {
    expect(() => buildFremoveSql('export.dmp', QUOTE)).toThrow(
      /Invalid directory object name/,
    );
    expect(() => buildImportSql({ ...GOOD, directoryName: QUOTE })).toThrow(
      /Invalid directory object name/,
    );
    expect(() =>
      buildReadImportLogSql({ ...GOOD, directoryName: QUOTE }),
    ).toThrow(/Invalid directory object name/);
    expect(() =>
      buildReadImportErrorsSql({ ...GOOD, directoryName: QUOTE }),
    ).toThrow(/Invalid directory object name/);
  });

  it('rejects a quoted log file name', () => {
    expect(() =>
      buildReadImportLogSql({ ...GOOD, logFileName: QUOTE }),
    ).toThrow(/Invalid log file name/);
    expect(() =>
      buildReadImportErrorsSql({ ...GOOD, logFileName: QUOTE }),
    ).toThrow(/Invalid log file name/);
    expect(() => buildReadExportLogSql(QUOTE)).toThrow(/Invalid log file name/);
  });

  it('rejects a quoted bucket name or S3 prefix', () => {
    expect(() =>
      buildDownloadFromS3Sql({
        bucketName: QUOTE,
        s3Prefix: 'export.dmp',
        directoryName: 'DATA_PUMP_DIR',
      }),
    ).toThrow(/Invalid S3 bucket name/);
    expect(() =>
      buildDownloadFromS3Sql({
        bucketName: 'my-bucket',
        s3Prefix: QUOTE,
        directoryName: 'DATA_PUMP_DIR',
      }),
    ).toThrow(/Invalid S3 prefix/);
  });

  // The task id is read back out of the instance's own DBMS_OUTPUT with
  // `\S+`, which would carry a quote through — and the database on the other
  // end is the system being migrated, not a trusted component.
  it('rejects a task id that did not come back as digits and hyphens', () => {
    expect(() => buildRdsTaskStatusSql(QUOTE)).toThrow(
      /Invalid rdsadmin task id/,
    );
    expect(() => buildRdsTaskStatusSql("1' || CHR(39) || '")).toThrow(
      /Invalid rdsadmin task id/,
    );
    // The real form, from an ap-southeast-2 RDS for Oracle 19c run.
    expect(() => buildRdsTaskStatusSql('1785212641337-8')).not.toThrow();
  });

  // Interpolated unquoted as a NUMBER, so a non-numeric value is PL/SQL
  // outright rather than merely escaping a literal.
  it('rejects a non-numeric FLASHBACK_SCN', () => {
    expect(() =>
      buildExportSql({
        jobName: 'mat-export-1',
        schemas: ['MATSCHEMA'],
        dumpFileName: 'export.dmp',
        flashbackScn: '1; DROP TABLE x',
      }),
    ).toThrow(/Invalid FLASHBACK_SCN/);
  });

  // The union type is erased at run time, so the value is still checked.
  it('rejects an unknown TABLE_EXISTS_ACTION', () => {
    expect(() =>
      buildImportSql({
        ...GOOD,
        tableExistsAction: "SKIP'||CHR(39)||'" as never,
      }),
    ).toThrow(/Invalid TABLE_EXISTS_ACTION/);
  });

  it('leaves the values MAT actually generates untouched', () => {
    expect(() =>
      buildImportSql({
        jobName: 'mat-import-8552fa34-1234-4321-abcd-0123456789ab',
        directoryName: 'DATA_PUMP_DIR',
        dumpFileName: 'FREEPDB1-8552fa34-1234-4321-abcd-0123456789ab.dmp',
        tableExistsAction: 'TRUNCATE',
      }),
    ).not.toThrow();
    expect(() =>
      buildDownloadFromS3Sql({
        bucketName: 'freepdb1-landing-123456789012',
        s3Prefix: 'FREEPDB1-8552fa34-1234-4321-abcd-0123456789ab.dmp',
        directoryName: 'DATA_PUMP_DIR',
      }),
    ).not.toThrow();
  });
});

describe('buildJobName', () => {
  const id = '8552fa34-1234-4321-abcd-0123456789ab';

  it('puts the database in the name so two databases never share a job', () => {
    expect(buildJobName('export', 'orcl-a', id)).toBe(
      `mat-export-orcl-a-${id}`,
    );
    expect(buildJobName('import', 'orcl-b', id)).toBe(
      `mat-import-orcl-b-${id}`,
    );
  });

  it('shortens a long project name to fit the 128-character limit', () => {
    const name = buildJobName('export', 'x'.repeat(200), id);
    expect(name).toHaveLength(128);
    expect(name.endsWith(`-${id}`)).toBe(true);
  });
});

describe('buildJobPresenceSql / parseJobPresence', () => {
  it("reads the job from its owner's job list, not by ATTACH", () => {
    const sql = buildJobPresenceSql('mat-export-proj-123');
    expect(sql).toContain(
      "FROM user_datapump_jobs WHERE job_name = 'mat-export-proj-123'",
    );
    expect(sql).not.toContain('ATTACH');
  });

  it('refuses a job name that could break out of the literal', () => {
    expect(() => buildJobPresenceSql("x' OR '1'='1")).toThrow(/job name/);
  });

  it.each([
    ['MAT_JOB_ABSENT\n', { presence: 'absent' }],
    [
      'MAT_JOB_PRESENT:STOP PENDING\n',
      { presence: 'present', state: 'STOP PENDING' },
    ],
    [
      'MAT_JOB_CHECK_ERROR:ORA-01031: insufficient privileges\n',
      { presence: 'unknown' },
    ],
    ['ERROR:\nORA-01017: invalid username/password\n', { presence: 'unknown' }],
  ])('parses %j', (stdout, expected) => {
    expect(parseJobPresence(stdout)).toEqual(expected);
  });
});
