/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { makeUserTask } from './execution-user-tasks.js';
import {
  ADD_REQUIRED_CONTEXT,
  migrationStacksDeletionCommands,
} from './migration-stacks.js';
import { makeExecutionAsyncTask } from './execution-async-tasks.js';
import { runDataPumpExport } from '../execution-runtime/data-pump-export.js';
import { runImportToRds } from '../execution-runtime/import-to-rds.js';
import { runStartDmsCdc } from '../execution-runtime/dms-cdc.js';
import { runReadinessEval } from '../execution-runtime/readiness-eval.js';
import { runFinalCdcWait } from '../execution-runtime/final-cdc-wait.js';
import { runDataValidation } from '../execution-runtime/data-validation.js';
import { ORACLE_EXECUTION_ROUTE } from '../execution-runtime/oracle-execution-route.js';
import {
  forgetExportScnsSentBack,
  forgetFrozenScns,
  forgetRefreshedExportScns,
  showSourceHosts,
  showValidation,
} from './oracle-execution-hooks.js';
import { ORACLE_STEPS } from '../execution-runtime/oracle-steps.js';
import { PROJECT_PLACEHOLDER } from '../execution-runtime/project-scoped-names.js';
import { landingBucketKeyAlias } from '../execution-runtime/landing-bucket.js';
import { REGION_PLACEHOLDER } from '../schema/execution-settings.js';
import { END_OF_SECTIONS } from '../utils/markdown.js';

const ON_ORACLE_ROUTE = { route: ORACLE_EXECUTION_ROUTE };

/** What the host the dump is uploaded from needs, which no stack grants it. */
export const DUMP_UPLOAD_GRANTS = `\`s3:PutObject\` and \`s3:AbortMultipartUpload\` on \`<bucket>/*\` (anything over ~8 MB uploads in parts), and \`kms:GenerateDataKey\` and \`kms:Decrypt\` on the bucket's KMS key, which S3 encrypts the dump with and decrypts again to join its parts. This prints the key's ARN for the policy: \`aws kms describe-key --region ${REGION_PLACEHOLDER} --key-id ${landingBucketKeyAlias(PROJECT_PLACEHOLDER)} --query KeyMetadata.Arn --output text\``;

/** For an Async Task safe to start again from the beginning: one an engine
 * restart ended runs again rather than leave its step waiting. */
const REPEATABLE_ON_ORACLE_ROUTE = {
  ...ON_ORACLE_ROUTE,
  resumeAfterRestart: true,
};

/**
 * Instantiates the 16 execution sub-process tasks (10 User Tasks +
 * 6 Async Tasks, DMS integration design §5.0; 19 from Stage 5 +
 * uf2aReportSourceValidation added in Stage 10, then the three shared
 * initial-load tasks below merged the six path-specific ones, and Path B's
 * test-snapshot branch — at1TestSnapshot → ut5TestOnTestRds — was removed;
 * ub2PauseTargetTriggers was added before CDC later). Structure was
 * built in Stage 5 with every Async Task stubbed (canned success callback, no
 * AWS/DB calls); Stage 6-10 replaced each stub body with the real
 * implementation behind the same task name.
 *
 * Path A and Path B are one spine from Export through Import done: A1 → U2 →
 * A2 are shared, and R1 only chooses which entry tasks run first (UB1's CDC
 * DDL, then UA1's quiesce, each when any database of the wave needs it)
 * before rejoining. Each of those three shared tasks
 * replaced a Path A / Path B pair that did the same work under two names —
 * the two Import tasks already shared one runner and one set of English
 * strings, and the two Export tasks differed only in the FLASHBACK_SCN.
 *
 * Every task carries guidance markdown, including the Async Tasks MAT runs
 * itself. A DBA watching a cutover needs to know what MAT is doing, how long
 * it should take, and how to check on it independently; without that the task
 * page is blank and the only account of the step lives in the design
 * documents. Each Async Task's guidance therefore states what it runs, what it
 * reports back, and — for the ones where it matters — whether re-running it is
 * safe, since Import is the one step in execution where a retry can destroy
 * Target data.
 */

// ─── Path A entry: quiesce the Source (§5.2) ─────────────────────────────────

/**
 * The user MAT exports as, in Hybrid mode: UA1 step 3 on Path A, and UB1 on
 * Path B, which connects it apart from DMS's own user.
 * One text so the two paths never drift. Continues a numbered list item, so
 * its lines are indented by three.
 */
const EXPORT_USER_SETUP = `**Create the DataPump-export user** MAT will connect as, granted \`DATAPUMP_EXP_FULL_DATABASE\`, \`DATA_PUMP_DIR\` write access, and a tablespace quota for DataPump's own bookkeeping — every statement here is load-bearing:
   \`\`\`sql edit
   CREATE USER mat_export IDENTIFIED BY "<password>";
   GRANT CREATE SESSION TO mat_export;
   GRANT CREATE TABLE TO mat_export;
   GRANT DATAPUMP_EXP_FULL_DATABASE TO mat_export;
   GRANT READ, WRITE ON DIRECTORY DATA_PUMP_DIR TO mat_export;
   GRANT EXECUTE ON SYS.DBMS_CRYPTO TO mat_export;

   -- Data Pump creates this job's master table as mat_export, in mat_export's
   -- own default tablespace, so that tablespace needs a quota. Read the name
   -- first: ALTER USER ... QUOTA takes a literal, never a subquery.
   SELECT default_tablespace FROM dba_users WHERE username = 'MAT_EXPORT';
   ALTER USER mat_export QUOTA UNLIMITED ON <default_tablespace>;
   \`\`\`
   **Run these in the database MAT will connect to** — the one the secret's \`connectValue\` names (the next step), not whichever instance your shell's \`ORACLE_SID\` happens to point at. A host running several databases will accept every statement above against the wrong one and report \`Grant succeeded\`; the export then fails with the same bare \`ORA-31626\` as if you had granted nothing, and MAT's check before the export will say that everything is in place — it checks the database *it* connects to, which is the right one. Confirm where you are before you start:
   \`\`\`sql
   SELECT SYS_CONTEXT('USERENV', 'DB_NAME')       AS db_name,
          SYS_CONTEXT('USERENV', 'CON_NAME')      AS con_name,
          SYS_CONTEXT('USERENV', 'INSTANCE_NAME') AS instance_name
     FROM dual;
   \`\`\`
   If the Source is a CDB and the migration target is a PDB, \`ALTER SESSION SET CONTAINER = <pdb>;\` first — a common user created in the root is not the local user MAT authenticates as.

   The quota and the \`DBMS_CRYPTO\` grant are the two that get skipped, and each then fails a long way from its cause:
   - **No quota** (or no \`CREATE TABLE\`) and \`DBMS_DATAPUMP.OPEN\` cannot create the master table. Measured on Oracle 21c, the only error Oracle returns is \`ORA-31626: job does not exist\` — it names neither the quota nor the table, and Oracle does *not* emit the \`ORA-31633\` that would point at the master table. MAT checks for this before the export starts and tells you which one is missing, but it cannot grant it for you.
   - **No \`DBMS_CRYPTO\`** and the export itself succeeds; the SHA-256 checksum MAT computes after the export fails with \`PLS-00201: identifier 'DBMS_CRYPTO' must be declared\`. On a large Source that would be an hour of export thrown away, so MAT checks this before the export too.

   If your Source is Amazon RDS for Oracle and you point MAT at the master user, it already holds all of these — this only bites a self-managed Source, where a freshly created user has no tablespace quota at all.

   \`DATA_PUMP_DIR\` normally already exists; check \`dba_directories\` before creating one, and make sure the OS path it points at has room for the dump.`;

export const ua1DbaQuiesce = makeUserTask(
  ORACLE_STEPS.dbaQuiesce,
  `Stop all application connections to the source Oracle database before MAT exports its data.

**The application stays down from this step until "Bring the target database online".** This database is migrated with DataPump only: MAT exports the source once, while nothing writes to it, and loads that copy into the target. If the application has to keep running during the migration, the database needs DataPump + DMS instead — change its migration strategy in Review Assessment before you go on.

After you click **Proceed**, MAT copies the source data to a file, you upload that file to S3, and MAT loads it into the target RDS.

## Steps

MAT connects to the Source and runs the Export itself:

1. **Schedule a maintenance window** — inform application teams of the downtime. It lasts until "Bring the target database online".
2. **Stop all application connections** to the source database. Confirm nothing is left writing:
   \`\`\`sql
   SELECT username, machine, program, COUNT(*)
     FROM v$session
    WHERE type = 'USER' AND username IS NOT NULL
    GROUP BY username, machine, program
    ORDER BY 4 DESC;
   \`\`\`
3. ${EXPORT_USER_SETUP}
4. **Put those credentials in the Source DB secret** — MAT reads them from Secrets Manager at \`<project>-source-db-credentials\`, never from this screen. The secret's JSON is \`{host, port, connectType, connectValue, username, password}\`, where \`connectType\` is \`SID\` or \`SERVICE_NAME\`. Write the password with \`aws secretsmanager put-secret-value\`, supplying it on **stdin** rather than as a command-line argument so it does not land in shell history.

## Before you click Proceed

- The application is stopped (or read-only) and no user sessions remain.
- The export user exists **with a tablespace quota and \`EXECUTE\` on \`DBMS_CRYPTO\`** (step 3), and \`<project>-source-db-credentials\` holds credentials that work. The first thing MAT does after you click **Proceed** is connect as that user, and a wrong password stops the migration of this database there. Existing-and-connectable is not enough: MAT checks the quota and the two grants before it starts the export and tells you which one is missing, but it cannot fix them for you.
  \`\`\`sql
  -- Run these as mat_export itself, over the host/port/connectValue in the
  -- secret, not as SYS on the Source host: that reads what the session
  -- actually has, roles included, *and* proves you granted in the database
  -- MAT will connect to rather than another one on the same host.
  SELECT tablespace_name, max_bytes FROM user_ts_quotas;   -- -1 means unlimited
  SELECT privilege FROM session_privs
   WHERE privilege IN ('UNLIMITED TABLESPACE', 'CREATE TABLE');
  SELECT object_name FROM all_objects
   WHERE owner = 'SYS' AND object_name = 'DBMS_CRYPTO';    -- one row
  \`\`\`
  A quota row on the default tablespace **or** \`UNLIMITED TABLESPACE\` in \`session_privs\` satisfies the first requirement — a user holding \`UNLIMITED TABLESPACE\` has no rows in \`user_ts_quotas\` at all, and that is fine.
${END_OF_SECTIONS}
When the application is stopped and the DataPump user is created, click **Proceed** — MAT then copies the source data to a file by itself.
`,
  { ...ON_ORACLE_ROUTE, describeTask: showSourceHosts },
);

// ─── Path B entry: Source DDL for CDC (§5.3) ─────────────────────────────────

export const ub1SourceDdl = makeUserTask(
  ORACLE_STEPS.sourceDdl,
  `Execute the permanent schema-level DDL required for DMS CDC before the initial load.

These statements assume a **self-managed source** — an Oracle database you administer yourself, where you hold \`SYS\` and can run \`ALTER DATABASE\`. That is the source MAT migrates from: on-premises Oracle, or Oracle you installed on a server or on Amazon EC2. The steps are the same either way.

A database migrated with DataPump + DMS connects two users to the Source, each read from its own secret: **\`dms_user\`**, as which DMS reads the changes once syncing starts, and **\`mat_export\`**, as which MAT exports the data right after this step. Keep them apart: DMS needs redo-reading privileges (LogMiner, or Binary Reader on a CDB), not DataPump's export privileges.

## Steps

\`\`\`sql
-- Enable ARCHIVELOG mode (if not already enabled), then verify it
SELECT log_mode FROM v$database;
\`\`\`

**Supplemental logging.** DMS needs minimal supplemental logging on the database, and the primary key of every table it replicates written to the redo. MAT syncs only databases whose tables in the migration schemas all have a primary key (a table without one keeps Hybrid data migration off), so primary-key logging is enough: logging all columns would only add redo.

On a non-CDB:

\`\`\`sql
ALTER DATABASE ADD SUPPLEMENTAL LOG DATA;
ALTER DATABASE ADD SUPPLEMENTAL LOG DATA (PRIMARY KEY) COLUMNS;
\`\`\`

**If the Source is a CDB** (the database being migrated is a PDB), the statements above do not do it. Inside the PDB they fail with \`ORA-31541: Supplemental logging is not enabled in CDB$ROOT\` until the root has minimal logging, and even after that DMS does not count logging set for the PDB as a whole: every table stops with \`Supplemental logging for table … is not enabled properly [1022310]\` while the task still reads as running. Add minimal logging in the root, and primary-key logging on each table of the migration schemas in the PDB:

\`\`\`sql edit
-- In CDB$ROOT
ALTER DATABASE ADD SUPPLEMENTAL LOG DATA;

-- In the PDB being migrated, naming its migration schemas
BEGIN
  FOR t IN (SELECT owner, table_name FROM dba_tables
             WHERE owner IN ('<SCHEMA1>', '<SCHEMA2>')
               AND temporary = 'N' AND nested = 'NO' AND dropped = 'NO'
               AND (iot_type IS NULL OR iot_type = 'IOT')) LOOP
    BEGIN
      EXECUTE IMMEDIATE 'ALTER TABLE "' || t.owner || '"."' || t.table_name ||
        '" ADD SUPPLEMENTAL LOG DATA (PRIMARY KEY) COLUMNS';
    EXCEPTION WHEN OTHERS THEN
      -- ORA-32588: the table has primary-key logging already.
      IF SQLCODE != -32588 THEN RAISE; END IF;
    END;
  END LOOP;
END;
/
\`\`\`

A table created in those schemas later needs the same \`ALTER TABLE\` before syncing starts.

Ensure **24–72 hours of archive logs** are retained on the source during migration.

The grants are the ones the AWS DMS User Guide lists for a self-managed Oracle source, plus LogMiner's. Without the dictionary views below, the endpoint's connection test fails with \`The access to Oracle view sys.dba_registry is not permitted\`, or with \`ORA-00942\` on \`SYS.OBJ$\`, which does not say it is a permission.

\`\`\`sql edit
CREATE USER dms_user IDENTIFIED BY "<password>";
GRANT CREATE SESSION TO dms_user;
GRANT SELECT ANY TABLE TO dms_user;
GRANT SELECT ANY TRANSACTION TO dms_user;
GRANT LOGMINING TO dms_user;
GRANT EXECUTE ON DBMS_LOGMNR TO dms_user;
GRANT SELECT ON V_$ARCHIVED_LOG TO dms_user;
GRANT SELECT ON V_$LOG TO dms_user;
GRANT SELECT ON V_$LOGFILE TO dms_user;
GRANT SELECT ON V_$LOGMNR_LOGS TO dms_user;
GRANT SELECT ON V_$LOGMNR_CONTENTS TO dms_user;
GRANT SELECT ON V_$DATABASE TO dms_user;
GRANT SELECT ON V_$DATABASE_INCARNATION TO dms_user;
GRANT SELECT ON V_$TRANSACTION TO dms_user;
GRANT SELECT ON V_$THREAD TO dms_user;
GRANT SELECT ON V_$PARAMETER TO dms_user;
GRANT SELECT ON V_$NLS_PARAMETERS TO dms_user;
GRANT SELECT ON V_$TIMEZONE_NAMES TO dms_user;
GRANT SELECT ON V_$CONTAINERS TO dms_user;   -- 12c and later
GRANT SELECT ON ALL_INDEXES TO dms_user;
GRANT SELECT ON ALL_OBJECTS TO dms_user;
GRANT SELECT ON ALL_TABLES TO dms_user;
GRANT SELECT ON ALL_USERS TO dms_user;
GRANT SELECT ON ALL_CATALOG TO dms_user;
GRANT SELECT ON ALL_CONSTRAINTS TO dms_user;
GRANT SELECT ON ALL_CONS_COLUMNS TO dms_user;
GRANT SELECT ON ALL_TAB_COLS TO dms_user;
GRANT SELECT ON ALL_IND_COLUMNS TO dms_user;
GRANT SELECT ON ALL_ENCRYPTED_COLUMNS TO dms_user;
GRANT SELECT ON ALL_LOG_GROUPS TO dms_user;
GRANT SELECT ON ALL_TAB_PARTITIONS TO dms_user;
GRANT SELECT ON SYS.DBA_REGISTRY TO dms_user;
GRANT SELECT ON SYS.OBJ$ TO dms_user;
GRANT SELECT ON DBA_TABLESPACES TO dms_user;
GRANT SELECT ON DBA_OBJECTS TO dms_user;
\`\`\`

Also grant \`SELECT ON GV_$TRANSACTION\` when the Source is RAC, and \`SELECT ON SYS.ENC$\` when it uses transparent data encryption (TDE).

**If the Source is a CDB** (the database being migrated is a PDB), the generated DMS source endpoint reads the redo with Binary Reader instead of LogMiner: DMS does not support LogMiner in a PDB, and its connection test fails with \`Log Miner is not supported in Oracle PDB environment\`. Binary Reader reads the redo files through Oracle directories it creates itself, so also grant:

\`\`\`sql
GRANT CREATE ANY DIRECTORY TO dms_user;
GRANT EXECUTE ON DBMS_FILE_TRANSFER TO dms_user;
GRANT EXECUTE ON DBMS_FILE_GROUP TO dms_user;
\`\`\`

If the redo logs are in ASM, DMS also needs \`SELECT ON V_$TRANSPORTABLE_PLATFORM\`.

**Register \`dms_user\` with DMS.** The DMS source endpoint reads Secrets Manager's \`<project>-dms-source-credentials\`, which is created with placeholders and a generated password; write the real values over both:

\`\`\`bash edit
aws secretsmanager put-secret-value \\
  --secret-id <project>-dms-source-credentials \\
  --secret-string file:///dev/stdin <<'EOF'
{"host":"<source-host>","port":1521,"username":"DMS_USER","password":"<password>"}
EOF
\`\`\`

DMS rejects \`;.:+{}*&,%\\\` in an endpoint password and does not say why when it fails, so choose one without them.

This secret holds no database name: the endpoint carries it, starting as the service name Discovery found (the inventory's source service name). When MAT starts syncing changes and the two differ, it sets it to the \`connectValue\` you give the export user below, so DMS reads the same PDB the export does.

**The export user MAT connects as:**

1. ${EXPORT_USER_SETUP}
2. **Register \`mat_export\` with MAT.** MAT connects to the Source for the export using Secrets Manager's \`<project>-source-db-credentials\` — never this screen, and never the connection you used in the Data Collector:

   \`\`\`bash edit
   aws secretsmanager put-secret-value \\
     --secret-id <project>-source-db-credentials \\
     --secret-string file:///dev/stdin <<'EOF'
   {"host":"<source-host>","port":1521,"connectType":"SERVICE_NAME","connectValue":"<service-or-pdb>","username":"MAT_EXPORT","password":"<password>"}
   EOF
   \`\`\`

   \`connectValue\` must name the database you ran the grants above in — on a CDB, the PDB being migrated. MAT points DMS at it too. The secret is created with placeholders and a generated password; overwrite both. A secret still holding placeholders stops the export immediately.

## Before you click Proceed

Confirm the source is actually ready for CDC. Each of these blocks CDC in a place far from its cause if it is wrong:

\`\`\`sql edit
-- ARCHIVELOG mode must be on. DMS cannot mine redo without it.
SELECT log_mode FROM v$database;                     -- ARCHIVELOG

-- Where the archived logs go. A path in the recovery area (FRA) shows up
-- below; any other path is a directory whose free space you check on the
-- host (df).
SELECT dest_id, destination FROM v$archive_dest WHERE status = 'VALID';
SELECT ROUND(space_limit / 1024 / 1024 / 1024, 1)       AS limit_gb,
       ROUND(space_used / 1024 / 1024 / 1024, 1)        AS used_gb,
       ROUND(space_reclaimable / 1024 / 1024 / 1024, 1) AS reclaimable_gb
  FROM v$recovery_file_dest;

-- How much archived log the Source writes per day (last 7 days).
SELECT TRUNC(completion_time) AS day,
       ROUND(SUM(blocks * block_size) / 1024 / 1024 / 1024, 2) AS archived_gb
  FROM v$archived_log
 WHERE completion_time > SYSDATE - 7 AND dest_id = 1
 GROUP BY TRUNC(completion_time) ORDER BY 1;

-- Supplemental logging, as set above. On a non-CDB:
SELECT supplemental_log_data_min, supplemental_log_data_pk
  FROM v$database;                                   -- YES, YES

-- On a CDB, inside the PDB (its v$database shows the root's values): every
-- table of the migration schemas has primary-key logging.
SELECT COUNT(*) FROM dba_tables t
 WHERE t.owner IN ('<SCHEMA1>', '<SCHEMA2>')
   AND t.temporary = 'N' AND t.nested = 'NO' AND t.dropped = 'NO'
   AND (t.iot_type IS NULL OR t.iot_type = 'IOT')
   AND NOT EXISTS (SELECT 1 FROM dba_log_groups g
                    WHERE g.owner = t.owner AND g.table_name = t.table_name
                      AND g.log_group_type IN ('PRIMARY KEY LOGGING', 'ALL COLUMN LOGGING'));   -- 0

-- On a non-CDB only (DMS reads it with LogMiner): dms_user can reach LogMiner.
-- A CDB source is read with Binary Reader instead, which needs the check below.
SELECT COUNT(*) FROM dba_sys_privs
 WHERE grantee = 'DMS_USER' AND privilege = 'LOGMINING';   -- 1

-- On a CDB only: dms_user can create the directories Binary Reader reads from.
SELECT COUNT(*) FROM dba_sys_privs
 WHERE grantee = 'DMS_USER' AND privilege = 'CREATE ANY DIRECTORY';   -- 1
\`\`\`

Confirm the secrets no longer hold placeholders — each should print \`0\`:

- \`aws secretsmanager get-secret-value --secret-id <project>-dms-source-credentials --query SecretString --output text | grep -c _PLACEHOLDER\`
- \`aws secretsmanager get-secret-value --secret-id <project>-source-db-credentials --query SecretString --output text | grep -c _PLACEHOLDER\`

**Re-test the DMS Source endpoint after filling the secret.** CloudFormation tested the endpoint when it deployed it, while \`<project>-dms-source-credentials\` still held placeholders, so the endpoint's last test reads \`failed\` however the secret looks now. MAT does not test it again before it starts syncing changes. Run the test yourself:

\`\`\`bash edit
TASK_ARN=$(aws cloudformation describe-stacks --region <region> --stack-name <project>-migration-sync \\
  --query "Stacks[0].Outputs[?OutputKey=='ReplicationTaskArn'].OutputValue" --output text)
read -r ENDPOINT_ARN INSTANCE_ARN <<< "$(aws dms describe-replication-tasks --region <region> \\
  --filters Name=replication-task-arn,Values="$TASK_ARN" \\
  --query 'ReplicationTasks[0].[SourceEndpointArn,ReplicationInstanceArn]' --output text)"
aws dms test-connection --region <region> \\
  --replication-instance-arn "$INSTANCE_ARN" --endpoint-arn "$ENDPOINT_ARN"

# The test takes about a minute. Repeat until Status is no longer "testing".
aws dms describe-connections --region <region> --filters Name=endpoint-arn,Values="$ENDPOINT_ARN" \\
  --query 'Connections[0].[Status,LastFailureMessage]' --output text
\`\`\`

Do not click Proceed until it reads \`successful\`. A \`failed\` status names the cause in \`LastFailureMessage\`: the secret, the listener or the network between the replication instance and the Source. One exception: when MAT starts syncing changes, it points the endpoint at the \`connectValue\` of \`<project>-source-db-credentials\` if the endpoint names a different database. So a failure that only says the service is unknown (\`ORA-12514\`), on an endpoint whose \`DatabaseName\` differs from that \`connectValue\`, is one MAT corrects itself.

**The archived logs' destination must hold everything written while they are kept.** The retention above means nothing deletes them until syncing has caught up, so the destination fills at the daily rate from the last query: allow at least that rate × the days of retention, beyond what is used now. When it fills, Oracle stops archiving and **the Source stops accepting writes** (\`ORA-00257: archiver error\`) — the application stops, not only syncing. On an Amazon RDS for Oracle Source, archived logs share the instance storage and are kept for \`archivelog retention hours\` (\`rdsadmin.rdsadmin_util.set_configuration\`): check the instance's \`FreeStorageSpace\` against the same rate instead.

Also confirm that the **DMS replication instance can reach the source listener** and that archived logs will be retained for the whole migration (24-72 hours). A CDC task that starts cleanly and then cannot find the redo it needs fails with \`Failed to add the REDO sequence\`, and by then the checkpoint may be unrecoverable.

## If syncing changes could not start for a database

The wave comes back here when the DMS CDC task could not start, and the table below shows the error for each database. Decide each one:

- **Retry the sync** — once the cause is fixed on the Source or in AWS (a grant, the DMS secret, the endpoint), MAT starts CDC again from the same SCN. The Export and the Import are not run again.
- **Export and import again** — when the error is \`Failed to add the REDO sequence\` (1022318): the redo of the Export's SCN is no longer in the archived logs, and only a newer SCN can start CDC. Raise the archived-log retention above first, and drop the Target schemas (\`DROP USER … CASCADE\`) before MAT loads the data into the target again.
- **Exclude** it. No later step of this run acts on it again: re-run the wave to bring it back, or migrate it in a new migration. Wave planning cannot move it to another wave.
${END_OF_SECTIONS}
Click **Proceed** once the DDL has been executed.
`,
  {
    ...ON_ORACLE_ROUTE,
    describeTask: showSourceHosts,
    refreshAfterFailed: ORACLE_STEPS.startDmsCdc,
    onProceed: forgetRefreshedExportScns,
  },
);

// ─── Shared initial load: Export → upload → Import (§6.4.1 B1-B3) ────────────
//
// One set of tasks for both paths. R1 has already run the entry tasks above;
// from here to Import done the work is identical, so the BPMN rejoins and R2
// counts afterwards whether any database still needs Path B's tail.

export const a1DataPumpExport = makeExecutionAsyncTask(
  ORACLE_STEPS.dataPumpExport,
  runDataPumpExport,
  `Nothing to do here — MAT runs this step itself, and this page reports what it is doing.

MAT exports the source data to a file, the same way for every database. The one difference is the snapshot point: for a database migrated with DataPump + DMS, the export is pinned to a \`FLASHBACK_SCN\` so DMS CDC can start replaying from exactly where the dump ends. For a database migrated with DataPump only, the application was stopped in "Stop the app and prepare the source DB", so there is no boundary to align.

## What MAT does

1. Assumes \`mat-migration-executor-<project>\` in the target account (with this migration's \`ExternalId\`) and reads the Source credentials from the \`<project>-source-db-credentials\` secret.
2. Checks that the export user can actually run an Export: a tablespace quota (or \`UNLIMITED TABLESPACE\`) for Data Pump's master table, \`CREATE TABLE\`, and \`EXECUTE\` on \`DBMS_CRYPTO\` for the manifest. Each of these otherwise fails later with an error that does not name it — see the export-user step in "Stop the app and prepare the source DB" or "Keep the app up and log source changes", which create the same user.
3. **DataPump + DMS only** — reads \`SELECT current_scn FROM v$database\` **before starting the export**, and pins the export to it with \`FLASHBACK_SCN\`. The same value becomes the DMS \`CdcStartPosition\` when syncing starts, which is what makes the hand-off lossless: the export contains the database exactly as of that SCN, and CDC replays everything after it.
4. Starts a \`DBMS_DATAPUMP\` schema-mode Export of the schemas in \`migrationSchemas\`, as job \`mat-export-<project>-<migration-id>\`, writing \`<db-identifier>-<migration-id>.dmp\` into \`DATA_PUMP_DIR\`. The dump is written at the Target's Oracle version, so importing into an older Target works.
5. Polls \`DBMS_DATAPUMP.GET_STATUS\` every 10 seconds until the job finishes. The window is sized from the Source's used storage, floored at 1 hour and capped at 12 — not a fixed timeout.
6. Computes the dump's SHA-256 **inside the Source database** (\`DBMS_CRYPTO\`) and writes it to \`s3://<project>-landing-<account>/<dmp-name>.sha256\`. MAT checks that this file is there before it loads the data into the target.
7. **DataPump + DMS only** — saves the SCN, so syncing can start from it.

With DataPump + DMS the **Source stays up throughout**: the application keeps writing, and DMS captures those writes from the redo log once syncing starts. With DataPump only, the application has been stopped since "Stop the app and prepare the source DB", so the dump is the whole story.

## Watching it from outside MAT

Connect to the Source as the master user:

\`\`\`sql edit
SELECT job_name, state, degree FROM dba_datapump_jobs
 WHERE job_name = 'mat-export-<project>-<migration-id>';
\`\`\`

The job's own log is \`mat-export-<project>-<migration-id>.log\` in \`DATA_PUMP_DIR\` — read it on the source host (resolve the OS path from \`dba_directories\`).

A job reported as \`NOT RUNNING\` is not necessarily a failure: DataPump tears the job down the moment it completes, so a fast export can be gone before the next poll. MAT reads the log to tell the two cases apart.

## If it fails

Export is the one DataPump step that **is** safe to re-run: MAT drops any prior job of the same name and passes \`reusefile\`, so the \`.dmp\` is overwritten rather than appended to. Read the error on this page first — the common ones are a Source credential that does not work (fix the secret, then retry) and \`DATA_PUMP_DIR\` running out of space (the dump needs room for the whole schema).

\`ORA-31626: job does not exist\` from \`DBMS_DATAPUMP.OPEN\`, with nothing else in the chain, means Data Pump could not create the job's master table — almost always the export user having no quota on its default tablespace. MAT's pre-flight check names that case before the export starts, so reaching this message means the check itself could not report — give the export user a quota as described in "Stop the app and prepare the source DB", and retry.

**DataPump + DMS only:**

- A re-run captures a **new, later SCN**. That is correct rather than a problem: the replacement export and the CDC start position are always taken together.
- \`ORA-01555 snapshot too old\` / \`ORA-08180 no snapshot found based on specified time\` means undo could not sustain the flashback for the length of the export. Increase \`UNDO_RETENTION\` (or the undo tablespace) and re-run, ideally during a quieter period. A database migrated with DataPump only never hits this, because its export is not pinned to a flashback point at all.
`,
  ON_ORACLE_ROUTE,
);

export const u2UploadDmp = makeUserTask(
  ORACLE_STEPS.uploadDmp,
  `Get the DataPump dump file into the S3 bucket MAT imports from: \`s3://<project>-landing-<account>/\` (created when you deployed the infrastructure).

The dump is a file in \`DATA_PUMP_DIR\` on the source host, so copy it up directly:

\`\`\`bash edit
aws s3 cp <db-identifier>-<migration-id>.dmp s3://<project>-landing-<account>/
\`\`\`

The host you run this from needs ${DUMP_UPLOAD_GRANTS}. **The deployment does not grant it**: the stack gives that bucket only to the RDS instance and to MAT's own execution role, and the host holding the dump is your infrastructure, outside those stacks. Confirm it **before** you reach this step — for a database migrated with DataPump only, the application has been stopped since "Stop the app and prepare the source DB", so an \`AccessDenied\` on this line makes that downtime longer. \`aws iam simulate-principal-policy\` answers it without writing anything.

The object name must be exactly \`<db-identifier>-<migration-id>.dmp\` — when MAT loads the data into the target RDS, it looks that name up in S3 and does not search for alternatives.

The \`.sha256\` checksum file is already there: MAT wrote it when it copied the source data to a file.

## Verify the upload before proceeding

When MAT loads the data into the target RDS, it checks that the \`.dmp\` and its \`.sha256\` both exist, but it does **not** compare them — the hash is a record of what the Source produced, not a gate. If the transfer is worth verifying, do it here, while the Source dump is still around. Both checks below read from the bucket, so the host needs \`s3:GetObject\` on \`<bucket>/*\` as well as the grants above.

**First, on the host that holds the dump.** This reads only the small \`.sha256\` object and the dump's metadata, not the dump itself:

\`\`\`bash edit
DMP=<data-pump-dir>/<dmp-name>      # the OS path of DATA_PUMP_DIR, from dba_directories
OBJ=s3://<project>-landing-<account>/<dmp-name>

# The file you uploaded is the one MAT hashed. MAT writes the hash in upper
# case and sha256sum prints lower case, so compare them as one case.
LOCAL=$(sha256sum "$DMP" | cut -d' ' -f1 | tr a-f A-F)
RECORDED=$(aws s3 cp "$OBJ.sha256" - | tr a-f A-F)
[ "$LOCAL" = "$RECORDED" ] && echo "hash matches" || echo "hash DIFFERS"

# The object is complete and encrypted with the bucket's KMS key.
stat -c %s "$DMP"
aws s3api head-object --bucket <project>-landing-<account> --key <dmp-name> \\
  --query '[ContentLength,ServerSideEncryption]' --output text   # <same size>  aws:kms
\`\`\`

The hash compares the file on the host with what MAT recorded, and the size shows the upload is not cut short. Neither reads the bytes in S3 back. To check those too, download the dump and hash it, which takes free space for the whole dump wherever you run it:

\`\`\`bash edit
aws s3 cp s3://<project>-landing-<account>/<dmp-name> /tmp/check.dmp
sha256sum /tmp/check.dmp | cut -d' ' -f1 | tr a-f A-F
aws s3 cp s3://<project>-landing-<account>/<dmp-name>.sha256 -; echo
rm /tmp/check.dmp
\`\`\`
${END_OF_SECTIONS}
Click **Proceed** once every dump file has finished uploading.
`,
  ON_ORACLE_ROUTE,
);

export const a2ImportToRds = makeExecutionAsyncTask(
  ORACLE_STEPS.importToRds,
  runImportToRds,
  `Nothing to do here — MAT runs this step itself. **Read the "If it fails" section before touching anything: this is the one migration step that a retry can make worse.**

MAT loads the data file it exported into the target RDS, the same way for every database.

## What MAT does

1. Confirms the \`.dmp\` and its \`.sha256\` manifest are both in \`s3://<project>-landing-<account>/\`, and reads the dump's real size (used to size the polling windows below).
2. Reads the Target master credentials from \`<project>-target-db-credentials\` and the RDS endpoint from the \`<project>-rds\` stack Outputs, then runs \`SELECT 1 FROM DUAL\` to confirm the credential actually works — so a secret that has drifted from the instance's master password is reported as a credential problem here, rather than as a bare \`ORA-01017\` from inside DataPump later.
3. Refuses to start if any schema being imported already holds tables. The Import runs at DataPump's default \`TABLE_EXISTS_ACTION = SKIP\`, so it would otherwise "succeed" while leaving old tables in place — a Target holding a mix of old and new rows, with nothing in the output to say so.
4. Calls \`rdsadmin.rdsadmin_s3_tasks.download_from_s3\` so RDS copies the dump into its own \`DATA_PUMP_DIR\`, polls that task to \`SUCCESS\`, then imports.
5. Polls the Import job to a terminal state, then deletes the staged dump from the Target's directory.
6. Records each identity column's kind as the Import left it (\`GENERATED ALWAYS\` or \`BY DEFAULT\`, and whether \`ON NULL\`). With DataPump + DMS the columns are changed before syncing starts, and "Compare source and target data" sets them back from this record. If it cannot be recorded, the task still succeeds and says so in its warnings — the data is loaded.
7. Deletes the dump from the source's \`DATA_PUMP_DIR\`, which the next Export on the same host needs the space of. If that fails, the task still succeeds and says so in its warnings.

\`COMPLETED_WITH_ERRORS\` is reported as **success with warnings**, not failure. The routine case on an Oracle-to-RDS move is a source-only role in the dump's grants (e.g. \`ORA-01924: role 'DB_DEVELOPER_ROLE' does not exist\`, a 23c role absent on 19c). The rows arrived; "Compare source and target data", which follows, remains the arbiter of correctness. Any warnings appear in this task's output.

## DataPump + DMS: syncing has not started yet

"Start syncing changes to the target" starts it after this step and "Pause triggers and jobs on the target", at the SCN MAT captured when it exported the data, so the writes the application made during this load are still in the Source's redo log waiting to be replayed. That is why the archived-log retention set in "Keep the app up and log source changes" matters: if the logs covering this window age out before syncing starts, CDC cannot start from that SCN.

A database migrated with DataPump only has no CDC — its application has been stopped since "Stop the app and prepare the source DB", so this dump is the whole story.

## Watching it from outside MAT

Against the **Target**:

\`\`\`sql edit
SELECT job_name, state FROM dba_datapump_jobs
 WHERE job_name = 'mat-import-<project>-<migration-id>';

-- The S3 → RDS download stage:
SELECT text FROM TABLE(rdsadmin.rds_file_util.read_text_file(
  'BDUMP', 'dbtask-<task-id>.log'));
\`\`\`

## If it fails

**Do not simply re-run it.** Import is not idempotent, and a second Import over a partially loaded schema is worse than the failure. Work out where it stopped first:

- **Failed before the Import job started** (a credential error, a missing \`.sha256\` file, the occupied-schema refusal) — nothing was written to the Target. Fix the cause and re-run.
- **Failed with the Import job still running** — wait. MAT gave up polling; DataPump did not stop working. Check \`dba_datapump_jobs\` and the job's log on the Target before doing anything.
- **Failed with data partially loaded** — the Target must be put back to a known state first. Either drop the imported schemas (\`DROP USER <schema> CASCADE\` — destroys Target data) and re-run from here, or, for a deliberate re-run over a known-partial load, re-run with \`TABLE_EXISTS_ACTION = TRUNCATE\`. MAT will not choose between those on your behalf: both destroy Target data.

For a database migrated with DataPump + DMS, if you export the data again as well, remember that the CDC start SCN moves with it.
`,
  ON_ORACLE_ROUTE,
);

// ─── Path B after Import: pause the Target's triggers and jobs ───────────────

/** The migrated schemas a trigger or job belongs to, in the SQL of UB2 and F2.
 * A trigger is matched by its table's owner too, so one another schema owns on
 * a migrated table is not missed. */
const TRIGGER_FILTER = `(owner IN ('<SCHEMA>') OR table_owner IN ('<SCHEMA>'))`;
const JOB_FILTER = `owner IN ('<SCHEMA>')`;

export const ub2PauseTargetTriggers = makeUserTask(
  ORACLE_STEPS.pauseTargetTriggers,
  `Disable the migrated schemas' triggers and scheduler jobs on the **Target** before MAT starts syncing changes. MAT does not do this itself: they are your application's logic, so turning them off here — and back on at "Bring the target database online" — stays with you.

## Why

The Import has just created them on the Target, enabled as they were on the Source. Once syncing starts, DMS applies every Source change to the Target as ordinary DML, so:

- **A trigger fires on every row DMS applies**, and writes what syncing also brings from the Source: an audit row recorded twice, a total updated twice, a row the trigger inserts colliding with the same row arriving from the Source.
- **A scheduler job runs on its schedule against the Target**: a nightly batch runs on the Target as well as on the Source, and DMS then applies the Source's results on top.

Either one leaves the Target holding rows the Source does not. "Compare source and target data" then reports a row-count mismatch, and leaves every sequence as it is rather than risk a collision with them.

The Import itself did not fire them: DataPump creates triggers after it has loaded the rows.

## Steps

Run these against the **Target** as the master user (the credentials are in \`<project>-target-db-credentials\`), with the schemas this database migrates in place of \`'<SCHEMA>'\` — for several, \`'APP', 'APP_AUDIT'\`.

1. **Disable them:**
   \`\`\`sql edit
   BEGIN
     FOR t IN (SELECT owner, trigger_name FROM dba_triggers
                WHERE ${TRIGGER_FILTER}
                  AND status = 'ENABLED') LOOP
       EXECUTE IMMEDIATE 'ALTER TRIGGER "' || t.owner || '"."' || t.trigger_name || '" DISABLE';
     END LOOP;
     FOR j IN (SELECT owner, job_name FROM dba_scheduler_jobs
                WHERE ${JOB_FILTER} AND enabled = 'TRUE') LOOP
       DBMS_SCHEDULER.DISABLE('"' || j.owner || '"."' || j.job_name || '"', force => TRUE);
     END LOOP;
   END;
   /
   \`\`\`
   The jobs include the ones created with the older \`DBMS_JOB\`: on the Target they are scheduler jobs named \`DBMS_JOB$_<n>\`. \`force => TRUE\` disables a job even while it runs, and lets that run finish.
2. **Wait for any job still running to finish**, or stop it with \`DBMS_SCHEDULER.STOP_JOB\`:
   \`\`\`sql edit
   SELECT owner, job_name, elapsed_time FROM dba_scheduler_running_jobs
    WHERE ${JOB_FILTER};
   \`\`\`

Leave them disabled until "Bring the target database online", which shows how to turn back on the ones the Source has enabled.

## Before you click Proceed

Each of these should print \`0\`:

\`\`\`sql edit
SELECT COUNT(*) FROM dba_triggers
 WHERE ${TRIGGER_FILTER} AND status = 'ENABLED';
SELECT COUNT(*) FROM dba_scheduler_jobs
 WHERE ${JOB_FILTER} AND enabled = 'TRUE';
SELECT COUNT(*) FROM dba_scheduler_running_jobs
 WHERE ${JOB_FILTER};
\`\`\`

Do not leave this step waiting for long. Syncing starts from the SCN of the export, so the time spent here is time the Source's archived logs must still cover — the retention set in "Keep the app up and log source changes".

## If you are back here

- **After "Export and import again"** — the new Import created the triggers and jobs again, enabled. Run the steps again.
- **After syncing could not start, and it is being retried** — nothing was imported again, so they are still disabled. Check with the queries above and proceed.
${END_OF_SECTIONS}
Click **Proceed** once the triggers and jobs are disabled.
`,
  ON_ORACLE_ROUTE,
);

// ─── Path B after Import: start DMS CDC (§5.3) ───────────────────────────────

export const ab3StartDmsCdc = makeExecutionAsyncTask(
  ORACLE_STEPS.startDmsCdc,
  runStartDmsCdc,
  `Nothing to do here — MAT runs this step itself. From here until cutover, DMS keeps the Target in step with the Source.

## What MAT does

1. Reads the DMS replication task ARN from the \`<project>-migration-sync\` stack Outputs, and the SCN MAT captured when it exported the data.
2. Sets every identity column on the Target to \`GENERATED BY DEFAULT ON NULL\`. Syncing inserts the Source's ids, and a \`GENERATED ALWAYS\` column refuses an id it did not generate (\`ORA-32795\`), so those rows would never arrive. The kinds the Import left are on record first — from "Load the data into the target RDS", or taken here if that could not record them — and "Compare source and target data" sets them back. If a column cannot be changed, the task fails and syncing does not start.
3. Starts the replication task with \`StartReplicationTask\` at \`CdcStartPosition\` = that SCN, so replay begins exactly where the dump ends.
4. Polls \`DescribeReplicationTasks\` until the task reports \`running\`, and fails if it reaches \`failed\` or \`stopped\` instead.
5. Keeps watching for another 30 seconds, and fails if the task falls back out of \`running\` or records a failure in that window. Some of the ways CDC cannot start — a start position the Source can no longer replay, above all — are not reported by \`StartReplicationTask\` at all: the call succeeds, the task goes \`running\`, and nothing is ever replicated.
6. Reads the start position back off the task and reports it, so the output says where CDC is *actually* replaying from rather than only what MAT asked for.

After this the migration is in **steady-state CDC**: the application keeps running against the Source, and changes flow continuously to the Target until "Sync the last changes, then stop syncing" stops the task at cutover.

## Start vs. resume, and why this task's output has two SCN fields

A DMS task that has never run must be started with \`start-replication\`; one that has run before is normally resumed with \`resume-processing\`, which continues from DMS's own checkpoint of where it stopped. **\`resume-processing\` ignores \`CdcStartPosition\` entirely** — so on a task that has run before, the SCN MAT sends is not necessarily the SCN CDC replays from.

That matters whenever the data has been exported again: the checkpoint then points into redo from *before* the dump the Target now holds. MAT therefore compares the recorded SCN against the position the task last started from, and uses \`start-replication\` at the new SCN when the recorded one is newer — exporting again moved the boundary, and resuming would replay against a Target that was reloaded underneath the checkpoint.

The output reports both sides so the two are never confused:

| Field | Meaning |
|---|---|
| \`requestedScn\` | The Export SCN MAT asked DMS to start at |
| \`effectiveStartPosition\` | The \`CdcStartPosition\` DMS reports after starting |
| \`startType\` | \`start-replication\`, \`resume-processing\`, or \`already-running\` |
| \`scnApplied\` | Whether CDC is running on \`requestedScn\` (false = DMS's own checkpoint) |

**\`scnApplied: false\` is not a failure**, and it is often correct — a resumed task's checkpoint is exactly where it should continue from. It does mean the dump/CDC boundary is whatever the checkpoint says rather than what the export captured, and that only actual data propagation, not an SCN comparison, can confirm the two join up.

## Watching it from outside MAT

\`\`\`bash edit
aws dms describe-replication-tasks \\
  --filters Name=replication-task-arn,Values=<task-arn> \\
  --query 'ReplicationTasks[0].[Status,ReplicationTaskStats]'

aws dms describe-table-statistics --replication-task-arn <task-arn> \\
  --query 'TableStatistics[?ValidationState!=\`Validated\`]'
\`\`\`

CloudWatch (namespace \`AWS/DMS\`) carries \`CDCLatencySource\` / \`CDCLatencyTarget\` — the same metrics "Check how far the target is behind" reports as cutover-readiness lag.

## If it fails

The failure is almost always one of two things, and the DMS task's CloudWatch log group says which:

- **Endpoint / permission** — the Source endpoint test fails on a missing grant from "Keep the app up and log source changes". \`Select permission check failed for SYS.OBJ$\` with \`ORA-00942\` is the signature one: \`dms_user\` cannot see \`SYS.OBJ$\` at all. Fix the grant, then re-run.
- **The start SCN is no longer reachable** — the archived logs covering it have aged out. \`Failed to add the REDO sequence 'xxxx' … [1022318]\` is this failure. CDC cannot be started from a point the Source can no longer replay; the recovery is a fresh export and load ("Export and import again" in "Keep the app up and log source changes") with a longer retention window, which also moves the start position forward to somewhere the Source still has.

  This is the failure the 30-second confirmation window exists for. A task left \`stopped\` for longer than the Source's archived-log retention (24 hours by default on Amazon RDS for Oracle) can hit it just by sitting there — nothing failed, the redo simply expired. If a run of this task is going to be interrupted for a day or more, raise that retention first.

Re-running this task is safe in itself: it starts a task that is not running, and starting an already-running task is not what it does.
`,
  ON_ORACLE_ROUTE,
);

// ─── Path B cutover gate: Q7 Readiness + F1 (§5.5) ──────────────────

export const aq7ReadinessEval = makeExecutionAsyncTask(
  ORACLE_STEPS.readinessEval,
  runReadinessEval,
  `Nothing to do here — MAT runs this step itself. It gathers the numbers you approve the cutover on in "Approve starting the cutover".

## What MAT does

DataPump + DMS only. Reads the DMS task's current state and its CloudWatch metrics, and reports:

- \`cdcLagSeconds\` — how far behind the Target is right now
- \`lagStable\` — \`true\` when the lag stayed at or below the database's Max CDC lag for the whole CDC lag sustained window (both set in Data Migration Settings). \`false\` when it went above the Max at any point in the window, or when CDC has not been running for the whole window yet (for example, just after syncing started). \`null\` when CloudWatch has no data point in the window
- \`cdcLagMaxInWindowSeconds\` / \`lagWindowMinutes\` — the highest lag in that window, and the window's length
- \`pendingChangesCount\` — changes captured but not yet applied
- \`dmsTaskStatus\` — the replication task's status
- \`sourceCurrentScn\` — a live Source SCN, for an advisory delta display

**This is advisory.** There is no pass/fail threshold and no gate here: the report is produced, and the decision is yours in "Approve starting the cutover".

\`sourceCurrentScn\` is **not** the SCN the cutover gate uses. That one is frozen once the application is stopped, in "Sync the last changes, then stop syncing"; this one is a live read taken whenever this step happens to run.

## If it fails

Nothing has changed on either database — this task only reads. The usual causes are a DMS or CloudWatch permission missing from \`mat-migration-executor-<project>\` (note that \`DescribeReplicationTasks\`, \`DescribeReplicationInstances\` and \`DescribeEndpoints\` are account-wide list operations that cannot be tag-scoped at all — a resource-tag condition on them is unsatisfiable, not merely unmatched), or a replication task that no longer exists. Safe to re-run.
`,
  REPEATABLE_ON_ORACLE_ROUTE,
);

export const uq7CutoverApproval = makeUserTask(
  ORACLE_STEPS.cutoverApproval,
  `Review the readiness report and approve starting the cutover. **This is the last step before downtime**: clicking Proceed leads to stopping the application, syncing the last changes, comparing the source and target data, and your decision to switch, then bringing the target database online.

This approves starting the downtime, not the switch itself: nothing has been compared yet. You decide whether to switch in "Review the results and decide on cutover", on the comparison report, and can still roll back there by restarting the Source application.

Open the **Check how far the target is behind** task on this migration's execution page to see the report.

## What to look at

- \`cdcLagSeconds\` — should be small and, more importantly, \`lagStable: true\`. A lag that is growing means the Target is falling behind faster than it is catching up, and the cutover window will not close.
- \`pendingChangesCount\` — how much is still to apply. Everything here has to drain after the application is stopped, so it is a direct estimate of your downtime.
- \`dmsTaskStatus\` — must be \`running\`.

The report is advisory — MAT applies no threshold. Nothing about clicking Proceed is reversible by clicking it again, so if the numbers do not look right, stop here rather than proceeding: the workflow waits.

## Before you click Proceed

- The cutover window is agreed with the application teams, and they are ready to stop the application.
- Someone is available right after to decide on the switch and bring the target online (DNS / security-group / connection-string changes) — the application is down from "Stop the application (downtime starts)" until "Bring the target database online", which includes syncing the last changes and comparing the data.
- You know how you would roll back: the Source is still intact.

## If the readiness check failed for a database

Its row in the table below says so, with the error. Decide it one of three ways — the application is still running on the Source, so waiting here costs no downtime:

- **Check again** — MAT runs the readiness check again for it and brings you back here with the new report. Right for a passing failure such as throttling.
- **Go on without the report** — for a failure that will not go away soon. Nothing is skipped that protects the data: after the application is stopped, MAT measures the lag and the pending changes itself, and does not stop CDC until they reach zero. What you lose is the estimate of your downtime.
- **Exclude** it. No later step of this run acts on it again: re-run the wave to bring it back, or migrate it in a new migration. Wave planning cannot move it to another wave.

A database you approve waits here for the ones checked again, and is not asked a second time.
${END_OF_SECTIONS}
Click **Proceed** to approve the cutover and move to quiescing the source application.
`,
  { ...ON_ORACLE_ROUTE, waiveAfterFailed: ORACLE_STEPS.readinessEval },
);

export const uq7qQuiesceSource = makeUserTask(
  ORACLE_STEPS.quiesceSource,
  `Stop all writes to the source application ahead of the final cutover. **Downtime starts here** and ends at "Bring the target database online".

## Steps

1. **Stop the application** (or put it into read-only/maintenance mode). Then confirm nothing is still writing. On a CDB, run these inside the PDB being migrated:
   \`\`\`sql edit
   -- Who is still connected. DMS's own sessions (DMS_USER, program repctl)
   -- and your own are expected; any other is a client to stop.
   SELECT username, machine, program, status
     FROM v$session
    WHERE type = 'USER' AND username IS NOT NULL;

   -- Who holds an open transaction. Expect no rows other than DMS_USER's.
   SELECT s.username, s.machine, s.program, t.start_time
     FROM v$transaction t JOIN v$session s ON s.saddr = t.ses_addr;

   -- Jobs that would write later. Expect no rows: disable each one, or
   -- confirm it does not write to the migration schemas.
   SELECT owner, job_name, next_run_date
     FROM dba_scheduler_jobs
    WHERE enabled = 'TRUE' AND owner IN ('<SCHEMA1>', '<SCHEMA2>');
   \`\`\`
   The session list alone does not show writers: a connected session may be idle, and a scheduler job writes without a session until it runs. A job owned by another user can still write to these schemas, so also check any job you know of that does. A single missed writer is the failure this step exists to prevent: a write after the frozen SCN is not replicated and is silently lost at cutover.

MAT reads and freezes the Source \`CURRENT_SCN\` itself in the next step, so there is nothing to enter here.
${END_OF_SECTIONS}
Click **Proceed** once the application is quiesced.
`,
  { ...ON_ORACLE_ROUTE, onInit: forgetFrozenScns },
);

export const af1FinalCdcWait = makeExecutionAsyncTask(
  ORACLE_STEPS.finalCdcWait,
  runFinalCdcWait,
  `Nothing to do here — MAT runs this step itself. This is the cutover gate: the point at which the Target is confirmed to hold everything the Source ever accepted.

## What MAT does

DataPump + DMS only.

1. Freezes the target SCN by reading the Source's \`CURRENT_SCN\` now that the application is quiesced.
   If the replication task is stopped (an earlier run of this task stopped it and then failed), MAT resumes it from DMS's own checkpoint first, which takes about a minute. A stopped task cannot apply anything, so its position would never reach the new SCN. A **failed** task is not restarted.
2. Waits until DMS has applied everything up to that SCN. DMS records the SCN it has applied up to in the Target's \`"awsdms_txn_state"\` table, and the gate clears once that SCN reaches the frozen SCN.
   DMS writes that table only when it writes to the Target. With the application stopped, nothing in the migration is left to apply, so the position moves through the task's status table (\`"awsdms_status"\`, written about once a minute). Expect the gate to clear **within a minute or two** after quiesce.
3. **Stops the replication task** once the gate clears, and reports \`gateClearedAt\` / \`stoppedAt\` with the \`appliedScn\` it cleared on.

A replication task deployed before MAT turned on its recovery table has no \`"awsdms_txn_state"\`. For such a task MAT falls back to waiting for CloudWatch lag and pending changes to drain, and reports a warning: that check can read as caught up while the last changes are still in flight, so compare the Target yourself before F2.

After this, CDC is over: the Source and Target no longer track each other, and any write that reaches the Source from now on is a divergence, not something that will be replicated.

## Watching it from outside MAT

How far DMS has applied, on the Target (as the master user). The SCN is in the \`checkpoint\` column, after its second \`#\`, in hex, written one of two ways depending on how DMS reads the Source's redo:

- **LogMiner** (a non-CDB Source): no dots. The SCN is the first 16 hex digits after the second \`#\`. For example, \`…#7873#00000000011B39DA…\` is \`0x00000000011B39DA\` = 18561498.
- **Binary Reader** (a PDB Source): the first two dot-separated hex fields after the second \`#\` are the SCN's wrap and base (wrap × 2^32 + base).

\`\`\`sql edit
SELECT state_time, checkpoint FROM "ADMIN"."awsdms_txn_state";
\`\`\`

\`aws dms describe-replication-tasks\` also shows a \`RecoveryCheckpoint\`, but DMS refreshes it only when the task stops, so it does not move while this task waits.

## If it fails

**Do not bring the Target online yet.** A failure here means MAT cannot confirm the Target is caught up, and "Bring the target database online" is the step that starts sending users to it.

- **The gate never cleared, and the applied SCN is short of the frozen SCN** — DMS has not written a position past the frozen SCN to the Target. Check the replication task's \`ControlTablesSettings.StatusTableEnabled\`: without the status table the position stays at the last change applied, and on a quiet Source it never moves. Committing to a table outside the migration does not help, because DMS skips that change. A task deployed from IaC generated before the setting was on needs it turned on (stop the task, change its settings, resume it; the IaC README has the steps), then re-run. If the setting is on and the position still does not move, check the replication task's log.
- **The gate never cleared, and MAT could not read the applied SCN** — the message gives the reason (the Target secret, the connection, the table). Fix it and re-run.
- **The gate never cleared on a task without the recovery table** — lag is not draining. Almost always a writer that was not stopped in "Stop the application (downtime starts)": check \`v$session\` on the Source again.
- **The replication task is failed** — MAT does not restart it. Read its CloudWatch log group and fix the cause. Then resume it (\`aws dms start-replication-task --start-replication-task-type resume-processing\`) and re-run. If the log mentions a REDO sequence (1022318), the redo at its checkpoint is gone from the Source's archived logs, and resuming cannot work: sending the database back to export and import again.
- **Stop-task failure after the gate cleared** — the data is fine; the replication task is just still running. Stop it with \`aws dms stop-replication-task\` and continue. If you re-run this task instead, it resumes the task if it has stopped in the meantime, and gates again on the new frozen SCN.

Re-running this task is safe: it re-checks the applied SCN against the same frozen SCN. Going back through UQ7Q forgets the frozen SCN, so it is taken again for that quiesce.
`,
  REPEATABLE_ON_ORACLE_ROUTE,
);

// ─── Shared tail: validate, decide, switch, release (§5.5, Phase 9) ──────────

export const uf2aReportSourceValidation = makeUserTask(
  ORACLE_STEPS.reportSourceValidation,
  `Comparing the source and target data failed, and the wave came back here. MAT reads both databases itself, so there is nothing to enter: fix the cause, then retry.

The table below shows the error for each database the comparison failed for. The usual causes:

- **Target credentials** — \`<project>-target-db-credentials\` and the instance's master password have drifted apart. The comparison reports this case by name.
- **Source credentials** — \`<project>-source-db-credentials\` no longer works for the export user, or the Source is not reachable. The Source is stopped for the application, not for MAT: the listener has to stay up.
- **A table the comparison cannot read** — reported per table in the comparison's output rather than failing the step; a failure here is one the comparison could not report around.

Decide each database: **Retry** runs the comparison again for it; **Exclude** takes it off the wave. On the Target the comparison only restarts sequences and sets identity columns back, so running it again is safe.
`,
  ON_ORACLE_ROUTE,
);

export const af3DataValidation = makeExecutionAsyncTask(
  ORACLE_STEPS.dataValidation,
  runDataValidation,
  `Nothing to do here — MAT runs this step itself. It produces the evidence that the migration moved the data intact, which you review in "Review the results and decide on cutover" before deciding to cut over.

## What MAT does

For each schema in \`migrationSchemas\`:

1. **Row counts** per table, Source vs Target.
2. **Checksums** per table, Source vs Target — every column is hashed (\`ORA_HASH\`, and \`DBMS_CRYPTO\` over the whole value for a CLOB, NCLOB or BLOB) and the row hashes are summed. This catches data that arrived in the right quantity but the wrong content, which row counts alone cannot — including a LOB that arrived cut short.
3. **Sequence values** (sequences created with \`CREATE SEQUENCE\`) — **restarts every Target sequence one past the Source's \`last_number\`** with \`ALTER SEQUENCE … RESTART START WITH\`, so post-cutover inserts cannot collide with rows that arrived using the Source's values. \`last_number\` is the on-disk high-water mark, already up to \`CACHE\` entries ahead of what the Source has issued, so one past it has never been issued. Reported per sequence as \`adjusted\`. **If any table's row count differs, no sequence is restarted** (\`skippedReason: row-count-mismatch\`): the Target may then hold rows of its own — written by a trigger or a test, say — that use the Target sequence's numbers, and moving the sequence back would collide with them.
4. **Identity columns** — keyed by table and column, since DataPump gives an identity column's \`ISEQ$$_*\` sequence a new name on the Target and \`ALTER SEQUENCE\` cannot change it. With DataPump + DMS, sets each column back to the kind recorded after the Import (syncing needed \`BY DEFAULT ON NULL\`) and restarts it at \`START WITH LIMIT VALUE\`, one past the column's current maximum. With DataPump only, the Import already left each column one past its maximum, and nothing is changed. Either way, it then checks that each column is the recorded kind and that its next id does not already exist. Reported per column in \`identityAdjustments\`.
5. **Primary-key integrity on the Target only** — duplicate PK values, and whether each PK constraint and its index is \`ENABLED\`/\`VALID\`. Target-only by design: it catches CDC apply anomalies and post-Import constraint state without needing a Source connection.

MAT reads the Source values live from the Source. \`overallPassed\` summarises the comparisons.

A \`sourceCount\` of \`null\` for one table means the Source read failed for that table alone — reported rather than aborting the whole report, so you can investigate that one table instead of losing the rest.

## Reading the result

- **Row count mismatch** — data missing or duplicated. With DataPump + DMS the usual cause is a CDC apply gap; with DataPump only, a load that reported \`COMPLETED_WITH_ERRORS\` for reasons worth re-reading in the warnings of "Load the data into the target RDS".
- **Checksum mismatch with matching counts** — same number of rows, different content. Character-set conversion of \`VARCHAR2\`/\`CHAR\` columns or a different database time zone (\`TIMESTAMP WITH LOCAL TIME ZONE\`) is the usual suspect. For a database migrated with DataPump + DMS, a LOB longer than DMS's LOB size limit that changed during syncing is another: DMS cuts it short and only logs a warning.
- **Checksum not computed** (\`sourceError\`/\`targetError\` set, checksums \`null\`) — that table was **not** verified, which is reported as a failure rather than passed over. Verify such a table by another means before releasing. The reasons:
  - \`UNSUPPORTED_TYPE:<type>\` — the table has a column no hash can read: \`LONG\`, \`LONG_RAW\`, \`BFILE\`, \`XMLTYPE\`, a \`REF\` or an object type.
  - \`NO_DBMS_CRYPTO\` — the table has a LOB column and the user MAT connects as cannot execute \`DBMS_CRYPTO\`. Grant it (\`GRANT EXECUTE ON sys.dbms_crypto TO <user>\`; on RDS, \`rdsadmin.rdsadmin_util.grant_sys_object('DBMS_CRYPTO', '<USER>')\`) and retry.
  - \`EXPR_TOO_LONG\`, or \`ORA-1489\` — the table is wide enough (several hundred columns) that the comparison expression did not fit.
  - anything else carries the Oracle error code.
- **Sequence missing on the Target** (\`missingOnTarget\`) — a Source sequence that does not exist on the Target at all. It is reported rather than restarted, because \`ALTER SEQUENCE\` on a name that is not there fails; a missing sequence means the schema did not import completely, so treat it as an incomplete migration rather than a sequence problem.
- **Sequences not restarted** (\`skippedReason: row-count-mismatch\`) — find out why the row counts differ first. Switching over with these sequences where they are can collide after cutover.
- **Identity column not back to its kind** (\`definitionMatches: false\`), or **next id already taken** (\`nextValueClear: false\`) — inserts after cutover would behave differently from the Source, or collide. \`identityRecordFound: false\` means a database migrated with DataPump + DMS has no record of its columns' kinds, so they were left as \`BY DEFAULT ON NULL\` and not restarted: export and import again, which records them anew.
- **PK integrity findings** — duplicate PKs or a disabled/invalid constraint. Fix before releasing; the application will assume these hold.

## If it fails

This task reads the Source, and on the Target restarts sequences and sets identity columns back; it does not touch table data. Safe to re-run: each of those changes gives the same result a second time. The common failure is a Target credential problem (the secret and the instance's master password have drifted apart — MAT reports that specifically).
`,
  REPEATABLE_ON_ORACLE_ROUTE,
);

export const ua3AppTesting = makeUserTask(
  ORACLE_STEPS.appTesting,
  `Decide whether to cut over to the Target. The data has been loaded and compared, but nothing has been switched yet.

This step always runs, for every database: it is the only place the migration decides to switch. The application on the Source is stopped — and for a database migrated with DataPump + DMS, syncing has drained and stopped — so the Target is not changing under you. Until "Bring the target database online", rolling back is just restarting the Source application.

For a database migrated with DataPump + DMS this is a different decision from "Approve starting the cutover": that one approved starting the downtime on the sync numbers, before anything had been compared. This one approves the switch on the comparison itself.

## Steps

1. **Review the report of "Compare source and target data"** on this migration's execution page: row counts, checksums, sequence values, identity columns and PK integrity. A mismatch is a reason to export again, not to switch.
2. **Optional: test the application** against the imported Target.
   - The endpoint is in the \`<project>-rds\` stack Outputs, and the master credentials are in the \`<project>-target-db-credentials\` secret.
   - Point a test copy of the application (or a validation script) at it, and exercise its read/write paths and any interfaces that depend on this database. Worth checking specifically: object counts and invalid objects, and anything that depends on a database link or a directory object, which do not survive a move unchanged.
   - This is the real Target, not a copy. Anything a test writes is still there after you approve, so prefer read-only checks, or remove what you wrote before proceeding.
   \`\`\`sql edit
   SELECT object_type, status, COUNT(*) FROM all_objects
    WHERE owner = '<schema>' GROUP BY object_type, status ORDER BY 1;
   \`\`\`
3. Decide **each database** in the table below:
   - **Continue** (approve cutover) — you then bring the target database online and switch the application's connection.
   - **Export and import again** — MAT goes back to copying the source data to a file, re-runs the DataPump export and load from scratch, and compares the data again before asking you here again. The Target schemas must be empty for that load to start, so drop them (\`DROP USER … CASCADE\`) before MAT loads the data into the target again.
     For a database migrated with DataPump + DMS, this also restarts syncing: the new export takes a newer SCN, syncing starts from it, and the wave goes through the readiness check, the cutover approval and stopping the application again. You can let the application back onto the Source in the meantime — the downtime ends here and starts again at "Stop the application (downtime starts)". This has not yet been run end to end with DataPump + DMS.

   The wave moves on together: a database you approve waits here until the ones sent back have been exported, imported and validated again, and then goes on to bring the target online with them. If one should not wait, exclude it instead: re-run the wave afterwards to bring it back, or migrate it in a new migration. Wave planning cannot move it to another wave.
`,
  // R4 counts the databases sent back, and Gateway_Q2A takes Flow_Q2A_Refresh
  // to A1 while there are any. testPassed is kept for instances started on
  // the BPMN before R4, whose gateway still reads it.
  {
    ...ON_ORACLE_ROUTE,
    decisionField: 'testPassed',
    refreshByDatabase: true,
    describeEntity: showValidation,
    onProceed: forgetExportScnsSentBack,
  },
);

export const f2BringOnline = makeUserTask(
  ORACLE_STEPS.bringOnline,
  `Switch traffic to the target database. **This ends the downtime that started at "Stop the app and prepare the source DB" (DataPump only) or "Stop the application (downtime starts)" (DataPump + DMS).**

You approved the switch in "Review the results and decide on cutover", on the comparison of Source and Target; with DataPump + DMS, MAT had already confirmed syncing caught up and stopped replication. After this step the Target is the system of record and there is no going back to the Source. Any write that reaches the Source after this point is a divergence, so make sure the Source stays closed to the application.

## Steps

1. **DataPump + DMS only: turn the triggers and jobs back on** that were disabled in "Pause triggers and jobs on the target". Syncing has stopped, so nothing applies rows to the Target any more. Turn on only what the Source has enabled — a trigger or job the Source keeps disabled stays disabled. On the **Source** (as \`mat_export\`, or any user that can read the \`DBA_\` views), list the statements:
   \`\`\`sql edit
   SET HEADING OFF FEEDBACK OFF PAGESIZE 0 LINESIZE 300
   SELECT 'ALTER TRIGGER "' || owner || '"."' || trigger_name || '" ENABLE;'
     FROM dba_triggers
    WHERE ${TRIGGER_FILTER} AND status = 'ENABLED'
   UNION ALL
   SELECT 'EXEC DBMS_SCHEDULER.ENABLE(''"' || owner || '"."' || job_name || '"'')'
     FROM dba_scheduler_jobs
    WHERE ${JOB_FILTER} AND enabled = 'TRUE';
   \`\`\`
   Then run its output against the **Target** as the master user. On a Source older than 19c, jobs created with \`DBMS_JOB\` are not in \`dba_scheduler_jobs\`: look them up in \`dba_jobs\` (\`broken = 'N'\`), and on the Target enable the \`DBMS_JOB$_<n>\` job whose \`job_action\` runs the same \`what\`.
2. **Update Route 53 / security group / endpoint configuration** to point application traffic at the target RDS instance, per the runbook MAT provided. The Target endpoint is in the \`<project>-rds\` stack Outputs.
3. **Open up connectivity** to the target database — the security group must allow the application's subnets/security groups on port 1521.
4. **Confirm you can actually reach it** from where the application runs, not just from your workstation:
   \`\`\`bash edit
   nc -zv <target-endpoint> 1521
   \`\`\`
5. **Keep the Source closed.** Leave the application's Source credentials revoked, or the Source's security group closed to the application, so nothing reconnects to it by accident.

## Before you click Proceed

- The Target accepts connections from the application's network.
- The Target is \`READ WRITE\` and \`PRIMARY\`:
  \`\`\`sql
  SELECT open_mode, database_role FROM v$database;
  \`\`\`
- The Source can no longer be written to by the application.
- DataPump + DMS: the Target has the same triggers and jobs enabled as the Source — both of these list the same names on each side:
  \`\`\`sql edit
  SELECT owner, trigger_name FROM dba_triggers
   WHERE ${TRIGGER_FILTER} AND status = 'ENABLED' ORDER BY 1, 2;
  SELECT owner, job_name FROM dba_scheduler_jobs
   WHERE ${JOB_FILTER} AND enabled = 'TRUE' ORDER BY 1, 2;
  \`\`\`
${END_OF_SECTIONS}
Click **Proceed** once the target database is reachable and ready to accept application traffic. Switching the application's connection string follows.
`,
  ON_ORACLE_ROUTE,
);

export const uf4Release = makeUserTask(
  ORACLE_STEPS.release,
  `Complete the migration by switching the application's connection string to the target database.

You approved the switch in "Review the results and decide on cutover", on the report of "Compare source and target data". If anything in it was left to investigate, settle it before you release — this is the last step, and after it MAT considers the migration done.

## Steps

1. **Switch the application connection string** to the target RDS endpoint (in the \`<project>-rds\` stack Outputs). Prefer a DNS alias over a hard-coded endpoint, so the next move does not need another application change.
2. **Restart applications** as needed to pick up the new connection.
3. **Confirm the application is operating correctly** against the target database — read and write paths, and any batch or interface jobs that only run on a schedule.

## Afterwards

This is not part of this task, but it is easy to forget:

- **The Source is still running**, and still holds the pre-cutover data. Keep it for as long as your rollback window requires, then decommission it deliberately.
- **The migration's stacks are still deployed.** Once you no longer need them, delete them with credentials for the target account: \`<project>-migration-sync\` first, where the project has one, with the replication or staging resources; then \`<project>-migration\`, with MAT's role, the \`<project>-landing-<account>\` bucket and the dump in it, the bucket's KMS key, the Source DB secret and MAT's network path to the database. MAT can no longer reach this migration's databases after that:
  \`\`\`bash edit
  ${migrationStacksDeletionCommands(PROJECT_PLACEHOLDER, REGION_PLACEHOLDER, { withSyncStack: true }).replaceAll('\n', '\n  ')}
  \`\`\`
  The database stacks and the database's admin secret stay. On an RDS target, the instance keeps listing its S3 integration role as active, but the role was in \`<project>-migration\` and is gone, so \`rdsadmin.rdsadmin_s3_tasks\` can no longer read from S3 on it. That is intended: the migration is over. Deploy \`<project>-migration\` again before you load anything into it from S3. To deploy the database again later, deploy only its stack, so the migration's stacks are not created again: \`npx cdk deploy --exclusively <project>-rds\` (or \`-rds-custom\` / \`-ec2\`), ${ADD_REQUIRED_CONTEXT}.
${END_OF_SECTIONS}
Click **Proceed** to mark the migration as released.
`,
  ON_ORACLE_ROUTE,
);
