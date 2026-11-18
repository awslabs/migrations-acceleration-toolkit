/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { publicProcedure } from '../init.js';
import {
  DataMigrationInputSchema,
  DataMigrationTaskStateSchema,
  GetDataMigrationGuidanceOutputSchema,
  ProceedDataMigrationOutputSchema,
  type IDataMigrationTaskState,
} from '../schema/data-migration.js';
import { TRPCError } from '@trpc/server';
import { createTaskStateStore } from './task-state-store.js';
import type { SourceEngine } from '../schema/source-engine.js';
import { TaskTokenInputSchema } from '../schema/task.js';
import { END_OF_SECTIONS } from '../utils/markdown.js';

const { ensureTasksDir, readTaskState, writeTaskState } =
  createTaskStateStore<IDataMigrationTaskState>('data-migration');

/**
 * dataMigration - User task initiator.
 * Creates task state and waits for user to proceed.
 */
export const dataMigration = publicProcedure
  .input(DataMigrationInputSchema)
  .mutation(async (opts) => {
    const { input, token, callback, migrationId, waveId } = opts.input;

    await ensureTasksDir();

    const taskState: IDataMigrationTaskState = {
      migrationId,
      ...(waveId ? { waveId } : {}),
      engine: input.engine,
      callback,
      createdAt: new Date().toISOString(),
      status: 'pending',
    };

    await writeTaskState(token, taskState);

    console.log(
      `[DataMigration] Created task ${token} for migration ${migrationId}`,
    );

    return {};
  });

/**
 * Get the current state of a data-migration task.
 */
export const getDataMigrationState = publicProcedure
  .meta({
    mcp: {
      enabled: true,
      name: 'get_data_migration_state',
      description:
        'Get the current state of a data-migration task by its token.',
    },
  })
  .input(TaskTokenInputSchema)
  .output(DataMigrationTaskStateSchema)
  .query(async (opts) => {
    const { token } = opts.input;
    try {
      return await readTaskState(token);
    } catch {
      throw new TRPCError({
        code: 'NOT_FOUND',
        message: `Data Migration task not found for token: ${token}`,
      });
    }
  });

/**
 * Get guidance markdown for the data-migration task.
 */
export const getDataMigrationGuidance = publicProcedure
  .meta({
    mcp: {
      enabled: true,
      name: 'get_data_migration_guidance',
      description: 'Get the guidance markdown for the data-migration task.',
    },
  })
  .input(TaskTokenInputSchema)
  .output(GetDataMigrationGuidanceOutputSchema)
  .query(async (opts) => {
    const { token } = opts.input;
    let state: IDataMigrationTaskState;
    try {
      state = await readTaskState(token);
    } catch {
      throw new TRPCError({
        code: 'NOT_FOUND',
        message: `Data Migration task not found for token: ${token}`,
      });
    }

    return { markdown: dataMigrationGuidance(state.engine) };
  });

function dataMigrationGuidance(engine: SourceEngine): string {
  switch (engine) {
    case 'oracle':
    case 'sqlserver':
    default:
      // Default to Oracle until we get individual guidance
      return ORACLE_DATA_MIGRATION_GUIDANCE;
  }
}

const ORACLE_DATA_MIGRATION_GUIDANCE = `# Data Migration

In this step you will migrate your Oracle database data to the target AWS environment. The migration method was determined during the assessment phase. Follow the guidance below for your specific migration method.

In an Oracle-only wave, you reach this step because **Hybrid data migration** is set to **No** in Data Migration Settings: MAT runs none of the migration steps, so you perform each of them yourself.

> **Important:** Ensure you have a tested **rollback plan** before starting the migration. Keep the source database available and writable until validation is complete.

---

## Identify Your Migration Method

The assessment recommended one of the following migration methods. Refer to the section that matches your migration:

| Migration Method | When Used |
|-----------------|-----------|
| **Oracle Data Pump** | Standard offline migration; moderate-sized databases |
| **Oracle Data Pump + AWS DMS (CDC)** | Near-zero downtime; tables without a primary key need a decision first (see the Oracle Data Pump + AWS DMS section) |
| **Oracle Data Pump + Oracle GoldenGate** | Near-zero downtime; preferred GoldenGate; all tables have PKs |
| **XTTS (Transportable Tablespaces)** | Large databases (>1 TB); Enterprise Edition; non-Windows source |

---

## Oracle Data Pump (Offline Migration)

Use this method for a straightforward offline migration with a planned maintenance window.

### 1. Prepare the Source Database

1. **Schedule a maintenance window** — inform application teams of the downtime
2. **Stop all application connections** to the source database
3. **Record the current SCN** (System Change Number) for consistency:
   \`\`\`sql
   SELECT current_scn FROM v$database;
   \`\`\`
4. **Create a Data Pump export directory** (if not already present):
   \`\`\`sql edit
   CREATE OR REPLACE DIRECTORY DATA_PUMP_DIR AS '/u01/datapump';
   GRANT READ, WRITE ON DIRECTORY DATA_PUMP_DIR TO migration_user;
   \`\`\`

### 2. Export Data from Source

Export schema by schema for better manageability. Use parallel mode for performance:

\`\`\`bash edit
# Export a schema (repeat for each schema)
expdp migration_user/password \\
  directory=DATA_PUMP_DIR \\
  logfile=export_schema1.log \\
  dumpfile=export_schema1_%U.dmp \\
  schemas=SCHEMA1 \\
  parallel=4 \\
  flashback_scn=<SCN_FROM_STEP_3>
\`\`\`

> **Tip:** Export tables with LOBs separately for better performance:
> \`\`\`bash edit
> expdp ... tables=SCHEMA1.LOB_TABLE1,SCHEMA1.LOB_TABLE2 dumpfile=lob_tables.dmp
> \`\`\`

### 3. Transfer Dump Files to AWS

**Via Amazon S3 (recommended):**

\`\`\`bash edit
# Upload dump files to the S3 bucket created when you deployed the infrastructure
aws s3 cp export_schema1_01.dmp s3://<project>-landing-<account>/
aws s3 cp export_schema1_02.dmp s3://<project>-landing-<account>/
\`\`\`

Then on the target RDS instance, use the RDS S3 integration to download:
\`\`\`sql edit
-- Grant S3 access to RDS instance (done via option group in RDS console)
exec rdsadmin.rdsadmin_s3_tasks.download_from_s3(
  p_bucket_name => '<project>-landing-<account>',
  p_s3_prefix => '',
  p_directory_name => 'DATA_PUMP_DIR'
);
\`\`\`

**Via AWS Direct Connect / DBMS_FILE_TRANSFER:**
\`\`\`sql edit
-- Create database link to target RDS
CREATE DATABASE LINK target_rds
  CONNECT TO admin IDENTIFIED BY "password"
  USING '(DESCRIPTION=(ADDRESS=(PROTOCOL=TCP)(HOST=<rds-endpoint>)(PORT=1521))(CONNECT_DATA=(SERVICE_NAME=orcl)))';

-- Transfer file
exec DBMS_FILE_TRANSFER.PUT_FILE('DATA_PUMP_DIR', 'export_schema1_01.dmp', 'DATA_PUMP_DIR', 'export_schema1_01.dmp', 'target_rds');
\`\`\`

### 4. Prepare the Target Database

Before importing, optimise the target for faster data load:

\`\`\`sql edit
-- Disable Multi-AZ during import (via RDS console — modify instance, disable Multi-AZ)
-- Set backup retention to 0 temporarily (disables archive logging)
exec rdsadmin.rdsadmin_util.set_configuration('archivelog retention hours', 0);

-- Create tablespaces matching source
CREATE TABLESPACE USERS DATAFILE SIZE 10G AUTOEXTEND ON;

-- Create users/schemas
CREATE USER SCHEMA1 IDENTIFIED BY "password" DEFAULT TABLESPACE USERS;
GRANT CONNECT, RESOURCE TO SCHEMA1;
\`\`\`

### 5. Import Data to Target

\`\`\`bash edit
# Import schema (repeat for each schema)
impdp admin/password@<rds-endpoint>/orcl \\
  directory=DATA_PUMP_DIR \\
  logfile=import_schema1.log \\
  dumpfile=export_schema1_%U.dmp \\
  schemas=SCHEMA1 \\
  parallel=4 \\
  table_exists_action=REPLACE
\`\`\`

### 6. Post-Import Steps

\`\`\`sql edit
-- Check for invalid objects
SELECT owner, object_type, object_name, status
FROM dba_objects
WHERE status = 'INVALID'
ORDER BY owner, object_type;

-- Recompile invalid objects
exec UTL_RECOMP.RECOMP_SERIAL();

-- Validate sequence values match source
SELECT sequence_name, last_number FROM dba_sequences WHERE sequence_owner = 'SCHEMA1';

-- Gather statistics for optimal performance
exec DBMS_STATS.GATHER_SCHEMA_STATS('SCHEMA1', cascade => TRUE);
\`\`\`

Re-enable Multi-AZ and backups via the RDS console after import completes.

---

## Oracle Data Pump + AWS DMS (Near-Zero Downtime)

Use this two-part approach to minimise downtime: a full load with Data Pump, then DMS replicates the changes made since. The infrastructure you deployed includes a DMS replication instance, source endpoint, target endpoint, and replication task.

### Before you start: tables without a primary key

If Data Migration Settings showed a **Recommend reason** for this database, some of its tables have no primary key. DMS identifies the row an UPDATE or DELETE applies to by its primary key. Without one it matches on every column, which needs supplemental logging of all columns, is slow on large tables, and changes every matching row when a table holds identical rows. Decide for each of those tables **before** the full load:

- **Add a primary key** (or a unique index on NOT NULL columns) on the source, if the application allows it. The Data Pump export then carries it to the target.
- **Exclude the table from the DMS task** with an \`exclude\` selection rule, and move it with Data Pump during the cutover window, while the application is stopped.
- **Keep it in the task** only if the application never updates or deletes its rows, such as an insert-only log table.

List the tables without a primary key in the migrated schemas:

\`\`\`sql edit
SELECT t.owner, t.table_name
  FROM dba_tables t
 WHERE t.owner IN ('<SCHEMA1>', '<SCHEMA2>')
   AND NOT EXISTS (SELECT 1 FROM dba_constraints c
                    WHERE c.owner = t.owner
                      AND c.table_name = t.table_name
                      AND c.constraint_type = 'P');
\`\`\`

### 1. Prepare Source Database for CDC

**The statements below differ depending on whether the source is self-managed Oracle or Amazon RDS for Oracle.** They are not interchangeable: RDS gives you no \`SYS\` access, so \`ALTER DATABASE\` fails outright and every \`SYS\` object grant has to go through \`rdsadmin.rdsadmin_util.grant_sys_object\`. Follow **the self-managed section** or **the Amazon RDS section** below, not both.

#### Self-managed Oracle source (EC2 / on-premises)

\`\`\`sql edit
-- Enable ARCHIVELOG mode (if not already enabled)
-- Enable supplemental logging at database level
ALTER DATABASE ADD SUPPLEMENTAL LOG DATA;

-- Enable supplemental logging for all columns on replicated tables
ALTER TABLE SCHEMA1.TABLE1 ADD SUPPLEMENTAL LOG DATA (ALL) COLUMNS;
-- (repeat for all tables, or use: ALTER DATABASE ADD SUPPLEMENTAL LOG DATA (ALL) COLUMNS)

-- Verify archive log mode
SELECT log_mode FROM v$database;
\`\`\`

Grant the DMS user the LogMiner privileges (the generated source endpoint uses LogMiner unless the Source is a CDB — see "Configure DMS Endpoints" below):

\`\`\`sql edit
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
\`\`\`

If the Source is a CDB (the database being migrated is a PDB), the generated endpoint uses Binary Reader, which also needs:

\`\`\`sql edit
GRANT CREATE ANY DIRECTORY TO dms_user;
GRANT EXECUTE ON DBMS_FILE_TRANSFER TO dms_user;
GRANT EXECUTE ON DBMS_FILE_GROUP TO dms_user;
\`\`\`

#### AWS-managed source (Amazon RDS for Oracle)

Run these as the **RDS master user**. \`ALTER DATABASE\` is not available; the \`rdsadmin\` procedures below are the supported equivalents.

\`\`\`sql
-- Archived-log retention. The COMMIT is mandatory, not stylistic:
-- AWS documents that set_configuration is not persisted without it.
EXEC rdsadmin.rdsadmin_util.set_configuration('archivelog retention hours', 24);
COMMIT;

-- Supplemental logging (minimal + primary key)
EXEC rdsadmin.rdsadmin_util.alter_supplemental_logging('ADD');
EXEC rdsadmin.rdsadmin_util.alter_supplemental_logging('ADD', 'PRIMARY KEY');

-- Verify
SELECT log_mode, supplemental_log_data_min, supplemental_log_data_pk FROM v$database;
SELECT name, value FROM rdsadmin.rds_configuration
 WHERE name = 'archivelog retention hours';
\`\`\`

System privileges the master user can grant directly:

\`\`\`sql edit
GRANT CREATE SESSION TO dms_user;
GRANT SELECT ANY TABLE TO dms_user;
GRANT SELECT ANY TRANSACTION TO dms_user;
GRANT LOGMINING TO dms_user;
\`\`\`

\`SYS\`-owned objects must go through \`grant_sys_object\` — a plain \`GRANT ... ON SYS.x\` fails with \`ORA-01031\` because the master user holds no grantable privilege on them:

\`\`\`sql edit
BEGIN
  FOR o IN (
    SELECT column_value AS obj FROM TABLE(sys.odcivarchar2list(
      -- Named only by AWS's AWS-managed privilege list. Its absence is what
      -- makes dms:TestConnection fail, and the error does not say "permission":
      --   Application-Message: Select permission check failed for SYS.OBJ$
      --   Application-Detailed-Message: ORA-00942: table or view does not exist
      -- DMS_USER cannot even see SYS.OBJ$, so Oracle reports it as missing
      -- rather than as forbidden. ALL_OBJECTS is not a substitute.
      'OBJ$',
      -- AWS-managed list, Oracle 12.1 and later.
      'REGISTRY$SQLPATCH',
      'V_$ARCHIVED_LOG', 'V_$LOG', 'V_$LOGFILE', 'V_$LOGMNR_LOGS',
      'V_$LOGMNR_CONTENTS', 'V_$DATABASE', 'V_$DATABASE_INCARNATION',
      'V_$TRANSACTION', 'V_$PARAMETER', 'V_$NLS_PARAMETERS', 'V_$INSTANCE',
      'V_$THREAD', 'V_$VERSION', 'V_$TIMEZONE_NAMES', 'V_$CONTAINERS',
      'DBA_TABLESPACES', 'DBA_OBJECTS', 'DBA_REGISTRY', 'DBA_USERS',
      'DBA_DIRECTORIES', 'DBA_SEGMENTS', 'DBA_EXTENTS', 'DBA_TYPES',
      'ALL_OBJECTS', 'ALL_TABLES', 'ALL_VIEWS', 'ALL_USERS', 'ALL_INDEXES',
      'ALL_IND_COLUMNS', 'ALL_TAB_COLS', 'ALL_CONSTRAINTS',
      'ALL_CONS_COLUMNS', 'ALL_LOG_GROUPS', 'ALL_TAB_PARTITIONS',
      'ALL_ENCRYPTED_COLUMNS'))
  ) LOOP
    BEGIN
      rdsadmin.rdsadmin_util.grant_sys_object(o.obj, 'DMS_USER', 'SELECT');
    EXCEPTION WHEN OTHERS THEN
      -- Reported, never silenced: this list spans several engine versions and a
      -- few entries legitimately do not exist on a given release, but a
      -- genuinely missing grant surfaces much later as a TestConnection error.
      DBMS_OUTPUT.PUT_LINE('SKIPPED ' || o.obj || ': ' || SQLERRM);
    END;
  END LOOP;
END;
/

-- SYS-owned PACKAGES take EXECUTE. DBMS_LOGMNR is listed unconditionally for an
-- RDS source: DMS calls into the LogMiner package on metadata paths regardless
-- of which redo reader the endpoint selects.
BEGIN
  FOR p IN (
    SELECT column_value AS pkg FROM TABLE(sys.odcivarchar2list(
      'DBMS_LOGMNR', 'DBMS_CRYPTO', 'DBMS_XMLGEN',
      'DBMS_FILE_TRANSFER', 'DBMS_FILE_GROUP'))
  ) LOOP
    BEGIN
      rdsadmin.rdsadmin_util.grant_sys_object(p.pkg, 'DMS_USER', 'EXECUTE');
    EXCEPTION WHEN OTHERS THEN
      DBMS_OUTPUT.PUT_LINE('SKIPPED ' || p.pkg || ': ' || SQLERRM);
    END;
  END LOOP;
END;
/
\`\`\`

One grant does **not** go through \`grant_sys_object\`: \`rdsadmin.rdsadmin_util\` is an RDS-specific package owned by \`RDSADMIN\`, not by \`SYS\`, so the procedure cannot reach it. DMS calls it to read RDS-managed configuration such as archived-log retention:

\`\`\`sql edit
GRANT EXECUTE ON rdsadmin.rdsadmin_util TO dms_user;
\`\`\`

Confirm the one grant whose absence blocks the endpoint before moving on — otherwise the failure surfaces only later, at \`TestConnection\` when you configure the DMS endpoints:

\`\`\`sql edit
SELECT COUNT(*) FROM dba_tab_privs
 WHERE grantee = 'DMS_USER' AND owner = 'SYS'
   AND table_name = 'OBJ$' AND privilege = 'SELECT';   -- must be 1
\`\`\`

Ensure **24–72 hours of archive logs** are retained on the source during migration (on RDS this is the \`archivelog retention hours\` setting above).

### 2. Full Load via Data Pump

Follow all six steps of **Oracle Data Pump (Offline Migration)** above to perform the initial full load. **Record the SCN** used in the Data Pump export — you will use it as the DMS CDC start point.

### 3. Configure DMS Endpoints

Both generated endpoints authenticate through Secrets Manager, so there are **no placeholder values to edit in the stack** — you fill in one secret instead:

- **Source endpoint**: populate the secret \`<project>-dms-source-credentials\` with the source database's \`host\`, \`port\`, \`username\` and \`password\`. It is created with placeholder \`host\`/\`username\` and a generated \`password\`; DMS reads it from inside the VPC, which is why it cannot be shared with the secret MAT itself uses to reach the source.
- **Target endpoint**: nothing to do. It references the RDS-managed secret \`<project>-target-db-credentials\` by name, and RDS keeps its \`host\` correct across failover and endpoint changes.
- The generated stack uses **LogMiner** (\`useLogMinerReader=Y;useBfile=N\`) for a non-CDB Source, which works on self-managed and RDS sources alike. Binary Reader offloads redo mining to the replication instance, but on an RDS source it additionally requires five path attributes pinned to a redo-log layout that is assigned per instance and is not derivable at generate time — so for a non-CDB it is a deliberate manual change, not the default. AWS suggests considering it above roughly 30 GB/hour of source redo.
- For a **CDB** Source (the inventory's PDB count is above 0) the generated stack uses **Binary Reader** (\`useLogMinerReader=N;useBfile=Y\`) instead: DMS does not support LogMiner in a PDB. That two-attribute form is the self-managed recipe; for an RDS for Oracle CDB source, add the per-instance path attributes to the endpoint by hand.
- The source endpoint's database name is the inventory's **source service name** (Discovery fills it with the PDB or database name), falling back to the database identifier when it is blank.

Run **Test connection** on both endpoints before continuing. A source failure of \`Select permission check failed for SYS.OBJ$\` / \`ORA-00942\` means the grants in "AWS-managed source (Amazon RDS for Oracle)" are incomplete, not that the credentials or networking are wrong.

### 4. Start DMS CDC Task

1. In the [AWS DMS Console](https://console.aws.amazon.com/dms/v2/home), navigate to **Replication tasks**
2. Modify the generated task to set the **CDC start position** to the SCN from the Data Pump export:
   - Start type: **Custom CDC start point**
   - Custom CDC start point: \`checkpoint:v1#0#<SCN_VALUE>\`
3. Start the replication task
4. Monitor **CDCLatencySource** and **CDCLatencyTarget** CloudWatch metrics — these should trend toward zero

### 5. Cutover

When CDC lag is near zero and you are ready to cut over:

1. **Stop all application connections** to the source database
2. Wait for DMS lag to reach **0 seconds**
3. **Stop the DMS task**
4. Perform final validation (see the Test & validate step)
5. **Update application connection strings** to point to the target database endpoint
6. Restart applications

---

## Oracle Data Pump + Oracle GoldenGate (Near-Zero Downtime)

The infrastructure you deployed includes a GoldenGate hub EC2 instance (\`r5.xlarge\`). You must install Oracle GoldenGate software on this instance.

### Prerequisites

- Oracle GoldenGate license and installation media
- All tables must have primary keys (required for GoldenGate replication)
- Oracle Enterprise Edition on source (for GoldenGate capture)

### Setup Steps

1. **Install GoldenGate** on the hub EC2 instance (connect via SSM Session Manager)
2. **Configure Extract** on the source database to capture changes
3. **Perform initial load** using Oracle Data Pump (follow steps 1–5 of **Oracle Data Pump (Offline Migration)** above)
4. **Configure Replicat** on the target database
5. **Start GoldenGate replication** from the SCN captured during Data Pump export
6. Monitor lag and perform cutover when lag reaches zero

Refer to [Using Oracle GoldenGate with Amazon RDS for Oracle](https://docs.aws.amazon.com/AmazonRDS/latest/UserGuide/Appendix.OracleGoldenGate.html) for detailed configuration steps.

---

## XTTS (Transportable Tablespaces — Large Databases)

Use XTTS for databases larger than 1 TB with Enterprise Edition. The infrastructure you deployed includes an XTTS staging EC2 instance.

### Overview

XTTS transfers data files at the physical level, significantly reducing migration time for large databases compared to logical export/import.

### Steps

1. **On the source database**, use the \`rman\` XTTS utility to create an incremental backup:
   \`\`\`bash
   # Run XTTS phase 1 — initial backup
   $ORACLE_HOME/rdbms/admin/xttdriver.pl -p 1
   \`\`\`
2. **Transfer the backup** to the XTTS staging EC2 instance (via S3 or Direct Connect)
3. **Run incremental backups** (can be repeated to reduce final downtime window):
   \`\`\`bash
   $ORACLE_HOME/rdbms/admin/xttdriver.pl -p 2
   \`\`\`
4. **Schedule final cutover window** — stop applications, run final incremental backup
5. **Import the tablespaces** into the target RDS instance using:
   \`\`\`sql edit
   exec rdsadmin.rdsadmin_transport_util.import_tablespace(
     p_tablespace_name => 'USERS',
     p_s3_bucket => '<bucket>',
     p_s3_prefix => 'xtts/'
   );
   \`\`\`
6. **Validate and cut over** (see the Test & validate step)

Refer to [Migrating using Oracle transportable tablespaces](https://docs.aws.amazon.com/AmazonRDS/latest/UserGuide/oracle-migrating-tts.html) for complete XTTS procedures.

---

## Monitoring During Migration

Monitor the following during data migration:

| Metric | Where to Monitor |
|--------|-----------------|
| DMS replication lag | CloudWatch: CDCLatencySource, CDCLatencyTarget |
| Source archive log space | Source DB: \`SELECT * FROM v$recovery_file_dest\` |
| Target storage usage | RDS Console → Storage metrics |
| Import progress | Data Pump log files |
| Invalid objects | \`SELECT count(*) FROM dba_objects WHERE status='INVALID'\` |

---

## Common Issues

| Issue | Resolution |
|-------|-----------|
| ORA-39776 (LOB error during import) | Import LOB tables separately with \`table_exists_action=REPLACE\` |
| DMS high replication lag | Increase DMS replication instance size; on a self-managed source, consider Binary Reader (\`useLogMinerReader=N;useBfile=Y\`) to move redo mining off the source — on an RDS source this also needs five instance-specific path attributes, so verify the redo-log layout first |
| Archive log space full | Increase retention or storage on source; reduce archive log retention after CDC starts |
| Invalid objects after import | Run \`UTL_RECOMP.RECOMP_SERIAL()\`; check for missing SYS object dependencies |
| Sequence out of sync | Manually advance sequences on target to exceed source values |
${END_OF_SECTIONS}
When data migration is complete and you have verified the data has transferred successfully, click **Proceed** to continue to the Test & validate step.
`;

/**
 * Proceed with the data-migration task, completing it successfully.
 */
export const proceedDataMigration = publicProcedure
  .input(TaskTokenInputSchema)
  .output(ProceedDataMigrationOutputSchema)
  .mutation(async (opts) => {
    const { token } = opts.input;

    const state = await readTaskState(token).catch(() => {
      throw new TRPCError({
        code: 'NOT_FOUND',
        message: `Data Migration task not found for token: ${token}`,
      });
    });

    if (state.status !== 'pending') {
      throw new TRPCError({
        code: 'BAD_REQUEST',
        message: `Task already completed`,
      });
    }

    const proceededAt = new Date().toISOString();
    state.status = 'completed';
    state.proceededAt = proceededAt;
    await writeTaskState(token, state);

    console.log(`[DataMigration] Proceeded for token ${token}`);

    try {
      const response = await fetch(state.callback, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          token,
          status: 'success' as const,
          output: { proceededAt },
        }),
      });

      if (!response.ok) {
        console.error(
          `[DataMigration] Callback failed for token ${token}: ${response.status} ${response.statusText}`,
        );
      } else {
        console.log(`[DataMigration] Callback successful for token ${token}`);
      }
    } catch (error) {
      console.error(
        `[DataMigration] Callback error for token ${token}:`,
        error,
      );
    }

    return { success: true };
  });
