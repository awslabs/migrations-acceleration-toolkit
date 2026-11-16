/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { publicProcedure } from '../init.js';
import {
  TestValidateInputSchema,
  TestValidateTaskStateSchema,
  GetTestValidateGuidanceOutputSchema,
  ProceedTestValidateOutputSchema,
  type ITestValidateTaskState,
} from '../schema/test-validate.js';
import { TaskTokenInputSchema } from '../schema/task.js';
import { TRPCError } from '@trpc/server';
import { createTaskStateStore } from './task-state-store.js';
import { END_OF_SECTIONS } from '../utils/markdown.js';

const { ensureTasksDir, readTaskState, writeTaskState } =
  createTaskStateStore<ITestValidateTaskState>('test-validate');

/**
 * testValidate - User task initiator.
 * Creates task state and waits for user to proceed.
 */
export const testValidate = publicProcedure
  .input(TestValidateInputSchema)
  .mutation(async (opts) => {
    const { token, callback, migrationId, waveId } = opts.input;

    await ensureTasksDir();

    const taskState: ITestValidateTaskState = {
      migrationId,
      ...(waveId ? { waveId } : {}),
      callback,
      createdAt: new Date().toISOString(),
      status: 'pending',
    };

    await writeTaskState(token, taskState);

    console.log(
      `[TestValidate] Created task ${token} for migration ${migrationId}`,
    );

    return {};
  });

/**
 * Get the current state of a test-validate task.
 */
export const getTestValidateState = publicProcedure
  .meta({
    mcp: {
      enabled: true,
      name: 'get_test_validate_state',
      description:
        'Get the current state of a test-validate task by its token.',
    },
  })
  .input(TaskTokenInputSchema)
  .output(TestValidateTaskStateSchema)
  .query(async (opts) => {
    const { token } = opts.input;
    try {
      return await readTaskState(token);
    } catch {
      throw new TRPCError({
        code: 'NOT_FOUND',
        message: `Test & Validate task not found for token: ${token}`,
      });
    }
  });

/**
 * Get guidance markdown for the test-validate task.
 */
export const getTestValidateGuidance = publicProcedure
  .meta({
    mcp: {
      enabled: true,
      name: 'get_test_validate_guidance',
      description: 'Get the guidance markdown for the test-validate task.',
    },
  })
  .input(TaskTokenInputSchema)
  .output(GetTestValidateGuidanceOutputSchema)
  .query(async (opts) => {
    const { token } = opts.input;
    try {
      await readTaskState(token);
    } catch {
      throw new TRPCError({
        code: 'NOT_FOUND',
        message: `Test & Validate task not found for token: ${token}`,
      });
    }

    const markdown = `# Test & Validate

In this step you will comprehensively test and validate the migrated Oracle database on AWS before completing the migration. Do not proceed until all critical validation checks pass and application teams have signed off.

> **Important:** Keep the source database available and writable until this step is complete. Do not decommission the source until you are fully satisfied with the target.

---

## Step 1: Database Connectivity Verification

Verify you can connect to the target database from all required locations:

\`\`\`bash edit
# Test connectivity using SQL*Plus
sqlplus admin/<password>@<rds-endpoint>:1521/orcl

# Test from application server
tnsping <rds-endpoint>:1521/orcl
\`\`\`

Verify the following connection paths work:
- Application servers → Target database (port 1521)
- DBA workstations → Target database
- Monitoring tools → Target database
- Any database links to other databases

---

## Step 2: Data Integrity Validation

### Row Count Comparison

Run the following on both source and target databases and compare results:

\`\`\`sql edit
-- Generate row counts for all tables in a schema
SELECT table_name, num_rows
FROM dba_tables
WHERE owner = 'SCHEMA1'
  AND num_rows IS NOT NULL
ORDER BY table_name;

-- For accurate counts (not statistics-based), use:
SELECT 'SELECT ''' || table_name || ''', COUNT(*) FROM ' || owner || '.' || table_name || ' UNION ALL'
FROM dba_tables
WHERE owner = 'SCHEMA1'
ORDER BY table_name;
\`\`\`

> **Tip:** Use a script to automate row count comparison across all schemas. Any discrepancy must be investigated and resolved before proceeding.

### Object Count Comparison

Compare database object counts between source and target:

\`\`\`sql edit
-- Compare object counts by type
SELECT object_type, COUNT(*) as count
FROM dba_objects
WHERE owner = 'SCHEMA1'
GROUP BY object_type
ORDER BY object_type;
\`\`\`

Verify the following object types match between source and target:

| Object Type | Source Count | Target Count | Match? |
|-------------|-------------|-------------|--------|
| TABLE | | | |
| INDEX | | | |
| PROCEDURE | | | |
| FUNCTION | | | |
| PACKAGE | | | |
| PACKAGE BODY | | | |
| TRIGGER | | | |
| VIEW | | | |
| SEQUENCE | | | |
| SYNONYM | | | |
| TYPE | | | |

### Invalid Objects Check

\`\`\`sql edit
-- Check for invalid objects (should be zero after recompilation)
SELECT owner, object_type, object_name, status
FROM dba_objects
WHERE owner IN ('SCHEMA1', 'SCHEMA2')  -- add all migrated schemas
  AND status = 'INVALID'
ORDER BY owner, object_type, object_name;
\`\`\`

All invalid objects must be resolved before proceeding.

### Sequence Validation

\`\`\`sql edit
-- Verify sequences are ahead of source values (to prevent PK conflicts)
SELECT sequence_name, last_number, increment_by, max_value
FROM dba_sequences
WHERE sequence_owner = 'SCHEMA1'
ORDER BY sequence_name;
\`\`\`

If any sequence on the target is behind the source, advance it:
\`\`\`sql edit
-- Advance a sequence to a safe value
ALTER SEQUENCE SCHEMA1.MY_SEQ INCREMENT BY 10000;
SELECT SCHEMA1.MY_SEQ.NEXTVAL FROM DUAL;
ALTER SEQUENCE SCHEMA1.MY_SEQ INCREMENT BY 1;
\`\`\`

### Data Checksum Validation (Critical Tables)

For business-critical tables, validate data integrity with checksums:

\`\`\`sql edit
-- Compare checksums for critical tables
SELECT SUM(ORA_HASH(col1 || col2 || col3)) as checksum
FROM SCHEMA1.CRITICAL_TABLE;
\`\`\`

Run this on both source and target and compare results.

---

## Step 3: Database Configuration Validation

### Character Set and Time Zone

\`\`\`sql
-- Verify character set matches source
SELECT value FROM nls_database_parameters WHERE parameter = 'NLS_CHARACTERSET';
SELECT value FROM nls_database_parameters WHERE parameter = 'NLS_NCHAR_CHARACTERSET';

-- Verify time zone
SELECT dbtimezone FROM dual;
SELECT sessiontimezone FROM dual;
\`\`\`

### Database Links

\`\`\`sql edit
-- Test all database links
SELECT db_link, username, host FROM dba_db_links;

-- Test each link
SELECT * FROM dual@<db_link_name>;
\`\`\`

### Constraints and Indexes

\`\`\`sql edit
-- Check for disabled constraints
SELECT owner, table_name, constraint_name, constraint_type, status
FROM dba_constraints
WHERE owner = 'SCHEMA1'
  AND status = 'DISABLED'
ORDER BY table_name;

-- Check for unusable indexes
SELECT owner, index_name, table_name, status
FROM dba_indexes
WHERE owner = 'SCHEMA1'
  AND status = 'UNUSABLE'
ORDER BY table_name;
\`\`\`

Rebuild any unusable indexes:
\`\`\`sql edit
ALTER INDEX SCHEMA1.MY_INDEX REBUILD;
\`\`\`

---

## Step 4: Performance Validation

### Gather Statistics

Ensure statistics are up to date for the query optimiser:

\`\`\`sql edit
-- Gather schema statistics
exec DBMS_STATS.GATHER_SCHEMA_STATS(
  ownname => 'SCHEMA1',
  cascade => TRUE,
  degree => 4
);

-- Gather dictionary statistics
exec DBMS_STATS.GATHER_DICTIONARY_STATS();
\`\`\`

### SQL Performance Comparison

Compare execution plans and performance for critical queries between source and target:

\`\`\`sql edit
-- Check execution plan on target
EXPLAIN PLAN FOR <your_critical_query>;
SELECT * FROM TABLE(DBMS_XPLAN.DISPLAY());
\`\`\`

If queries perform significantly worse on the target:
- Verify statistics are gathered
- Check if indexes exist and are usable
- Review instance sizing (CPU, memory, IOPS)
- Use SQL Plan Baselines to import plans from source if needed

### Instance Performance Metrics

Monitor the following during load testing:

| Metric | Acceptable Range | Actual |
|--------|-----------------|--------|
| CPU Utilisation | < 80% sustained | |
| Read IOPS | Within provisioned limits | |
| Write IOPS | Within provisioned limits | |
| Storage latency | < 5ms (gp3/io2) | |
| DB connections | < max_connections | |
| Buffer cache hit ratio | > 95% | |

Use **Amazon RDS Performance Insights** (for RDS/RDS Custom) or **Amazon CloudWatch** metrics to monitor these values.

---

## Step 5: Application Functional Testing

Work with application teams to run acceptance tests against the target database:

### Pre-Testing Setup

1. **Configure a test environment** pointing to the target database (do not switch production yet)
2. **Update connection strings** in the test environment to use the target endpoint
3. **Upgrade Oracle client software** if the target Oracle version is newer than the source

### Functional Test Checklist

- Application can connect and authenticate successfully
- All CRUD operations (Create, Read, Update, Delete) work correctly
- Stored procedures and functions execute without errors
- Triggers fire correctly on DML operations
- Batch jobs and scheduled tasks complete successfully
- Reports produce correct results matching source database
- Any Oracle-specific features used (APEX, XML DB, Text, etc.) function correctly
- Database links to other systems work correctly

### Performance Testing

- Critical transactions complete within SLA thresholds
- Batch jobs complete within their scheduled windows
- Concurrent user load test passes (simulate expected peak load)
- Query response times are comparable to or better than source

---

## Step 6: High Availability and Backup Validation

### Re-enable Production Settings

After testing is complete, re-enable settings that were disabled during import:

\`\`\`sql
-- Re-enable archive logging (set backup retention > 0 in RDS console)
-- This is done via RDS console: Modify → Backup retention period → set to desired value
\`\`\`

Via AWS Console:
1. **Enable Multi-AZ** (if required): RDS Console → Modify → Multi-AZ deployment → Yes
2. **Set backup retention**: RDS Console → Modify → Backup retention period → 7 days (or as required)
3. **Enable Performance Insights**: RDS Console → Modify → Performance Insights → Enable

### Test Failover (Multi-AZ)

\`\`\`bash edit
# Trigger a Multi-AZ failover test (RDS will fail over to standby)
aws rds reboot-db-instance --db-instance-identifier <db-identifier> --force-failover
\`\`\`

Verify:
- Failover completes within your RTO (typically 60–120 seconds for RDS)
- Application reconnects automatically after failover
- No data loss after failover (RPO = 0 for synchronous Multi-AZ)

### Backup and Restore Test

\`\`\`bash edit
# Verify automated backups are running
aws rds describe-db-snapshots --db-instance-identifier <db-identifier> --snapshot-type automated

# Test point-in-time restore to a new instance
aws rds restore-db-instance-to-point-in-time \\
  --source-db-instance-identifier <db-identifier> \\
  --target-db-instance-identifier <db-identifier>-restore-test \\
  --restore-time <ISO8601-timestamp>
\`\`\`

---

## Step 7: Monitoring and Alerting Setup

Before cutover, ensure monitoring is in place:

### CloudWatch Alarms

Set up the following CloudWatch alarms for the RDS instance:

\`\`\`bash edit
# High CPU alarm
aws cloudwatch put-metric-alarm \\
  --alarm-name "<db>-HighCPU" \\
  --metric-name CPUUtilization \\
  --namespace AWS/RDS \\
  --dimensions Name=DBInstanceIdentifier,Value=<db-identifier> \\
  --statistic Average --period 300 --threshold 80 \\
  --comparison-operator GreaterThanThreshold \\
  --evaluation-periods 3 --alarm-actions <sns-topic-arn>

# Low storage alarm
aws cloudwatch put-metric-alarm \\
  --alarm-name "<db>-LowStorage" \\
  --metric-name FreeStorageSpace \\
  --namespace AWS/RDS \\
  --dimensions Name=DBInstanceIdentifier,Value=<db-identifier> \\
  --statistic Average --period 300 --threshold 10737418240 \\
  --comparison-operator LessThanThreshold \\
  --evaluation-periods 1 --alarm-actions <sns-topic-arn>
\`\`\`

Recommended alarms:
- High CPU utilisation (> 80%)
- Low free storage space (< 10 GB)
- High database connections
- Replication lag (if using read replicas)
- Failed login attempts

---

## Step 8: Final Validation Checklist

Complete this checklist before proceeding to cutover:

### Data Validation
- Row counts match between source and target for all tables
- Object counts match (tables, indexes, procedures, functions, packages, triggers, views, sequences)
- No invalid objects remain
- Sequences are ahead of source values
- Checksums match for critical tables
- Database links are functional

### Configuration Validation
- Character set matches source
- Time zone matches source
- All constraints are enabled
- All indexes are valid and usable
- Statistics are gathered

### Application Validation
- All functional tests pass
- Performance meets SLA requirements
- Batch jobs complete successfully
- Application team sign-off obtained

### Operations Readiness
- Multi-AZ enabled (if required)
- Automated backups configured
- Backup restore tested
- Failover tested
- CloudWatch alarms configured
- Runbook for cutover documented
- Rollback plan documented and tested

---

## Rollback Plan

If critical issues are found during testing:

1. **Keep the source database running** — do not decommission until fully satisfied
2. **Document all issues found** with severity and resolution status
3. **For DMS/GoldenGate migrations**: reverse CDC replication can be configured to sync changes back to source if needed
4. **Escalate unresolved issues** to your AWS account team or AWS Support
${END_OF_SECTIONS}
When all validation checks pass and application teams have signed off, click **Proceed** to complete the migration workflow.
`;

    return { markdown };
  });

/**
 * Proceed with the test-validate task, completing it successfully.
 */
export const proceedTestValidate = publicProcedure
  .input(TaskTokenInputSchema)
  .output(ProceedTestValidateOutputSchema)
  .mutation(async (opts) => {
    const { token } = opts.input;

    const state = await readTaskState(token).catch(() => {
      throw new TRPCError({
        code: 'NOT_FOUND',
        message: `Test & Validate task not found for token: ${token}`,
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

    console.log(`[TestValidate] Proceeded for token ${token}`);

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
          `[TestValidate] Callback failed for token ${token}: ${response.status} ${response.statusText}`,
        );
      } else {
        console.log(`[TestValidate] Callback successful for token ${token}`);
      }
    } catch (error) {
      console.error(`[TestValidate] Callback error for token ${token}:`, error);
    }

    return { success: true };
  });
