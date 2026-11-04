/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { publicProcedure } from '../init.js';
import {
  DeployInfrastructureInputSchema,
  DeployInfrastructureTaskStateSchema,
  GetDeployInfrastructureGuidanceOutputSchema,
  ProceedDeployInfrastructureOutputSchema,
  GetDeployInfrastructureDatabasesOutputSchema,
  type IDeployInfrastructureTaskState,
} from '../schema/deploy-infrastructure.js';
import { TaskTokenInputSchema } from '../schema/task.js';
import { resolveExecutionRecords } from '../execution-runtime/resolve-record.js';
import { checkOracleDeployment } from '../execution-runtime/oracle-deploy-check.js';
import { withoutMovedOut } from '../execution-runtime/wave-roster-store.js';
import { mapWithConcurrency } from '../utils/concurrency.js';
import { errorMessage } from '../utils/errors.js';
import { DEFAULT_MAX_CONCURRENT_ENTITIES } from './execution-async-tasks.js';
import { TRPCError } from '@trpc/server';
import { createTaskStateStore } from './task-state-store.js';
import { sqlServerDeployInfrastructureGuidance } from './sqlserver-execution-tasks.js';
import { DUMP_UPLOAD_GRANTS } from './oracle-execution-tasks.js';
import { END_OF_SECTIONS } from '../utils/markdown.js';

const { ensureTasksDir, readTaskState, writeTaskState } =
  createTaskStateStore<IDeployInfrastructureTaskState>('deploy-infrastructure');

/**
 * deployInfrastructure - User task initiator.
 * Creates task state and waits for user to proceed.
 */
export const deployInfrastructure = publicProcedure
  .input(DeployInfrastructureInputSchema)
  .mutation(async (opts) => {
    const { input, token, callback, migrationId, waveId } = opts.input;

    await ensureTasksDir();

    const taskState: IDeployInfrastructureTaskState = {
      migrationId,
      ...(waveId ? { waveId } : {}),
      engine: input.engine,
      ...(input.entityIds ? { entityIds: input.entityIds } : {}),
      callback,
      createdAt: new Date().toISOString(),
      status: 'pending',
    };

    await writeTaskState(token, taskState);

    console.log(
      `[DeployInfrastructure] Created task ${token} for migration ${migrationId}`,
    );

    return {};
  });

/**
 * Get the current state of a deploy-infrastructure task.
 */
export const getDeployInfrastructureState = publicProcedure
  .meta({
    mcp: {
      enabled: true,
      name: 'get_deploy_infrastructure_state',
      description:
        'Get the current state of a deploy-infrastructure task by its token.',
    },
  })
  .input(TaskTokenInputSchema)
  .output(DeployInfrastructureTaskStateSchema)
  .query(async (opts) => {
    const { token } = opts.input;
    try {
      return await readTaskState(token);
    } catch {
      throw new TRPCError({
        code: 'NOT_FOUND',
        message: `Deploy Infrastructure task not found for token: ${token}`,
      });
    }
  });

/**
 * The wave's databases with their deployment as MAT reads it now (06 D-4 (i),
 * Stage 3-3): read when the page opens and again on request, so the operator
 * sees a missing stack or an account MAT cannot enter before the Source is
 * stopped. Oracle's only: empty for SQL Server, and for a task without
 * databases (mixed waves).
 */
export const getDeployInfrastructureDatabases = publicProcedure
  .input(TaskTokenInputSchema)
  .output(GetDeployInfrastructureDatabasesOutputSchema)
  .query(async (opts) => {
    const { token } = opts.input;
    let state: IDeployInfrastructureTaskState;
    try {
      state = await readTaskState(token);
    } catch {
      throw new TRPCError({
        code: 'NOT_FOUND',
        message: `Deploy Infrastructure task not found for token: ${token}`,
      });
    }
    if (state.engine !== 'oracle' || !state.entityIds?.length) {
      return { rows: [] };
    }
    const entityIds = await withoutMovedOut(
      state.migrationId,
      state.waveId,
      state.entityIds,
    );
    let records: Awaited<ReturnType<typeof resolveExecutionRecords>>;
    try {
      records = await resolveExecutionRecords(state.migrationId, entityIds);
    } catch (error) {
      // A plain Error reaches the page as "An unexpected error occurred"
      // (middleware/error.ts); which databases are missing is the point.
      throw new TRPCError({
        code: 'NOT_FOUND',
        message: errorMessage(error),
        cause: error,
      });
    }
    // The same limit as the execution's Async Tasks: each row makes STS,
    // CloudFormation and Secrets Manager calls into the Target account.
    const rows = await mapWithConcurrency(
      records,
      DEFAULT_MAX_CONCURRENT_ENTITIES,
      (record) => checkOracleDeployment(state.migrationId, record),
    );
    return { rows };
  });

/**
 * Get guidance markdown for the deploy-infrastructure task.
 */
export const getDeployInfrastructureGuidance = publicProcedure
  .meta({
    mcp: {
      enabled: true,
      name: 'get_deploy_infrastructure_guidance',
      description:
        'Get the guidance markdown for the deploy-infrastructure task.',
    },
  })
  .input(TaskTokenInputSchema)
  .output(GetDeployInfrastructureGuidanceOutputSchema)
  .query(async (opts) => {
    const { token } = opts.input;
    let state: IDeployInfrastructureTaskState;
    try {
      state = await readTaskState(token);
    } catch {
      throw new TRPCError({
        code: 'NOT_FOUND',
        message: `Deploy Infrastructure task not found for token: ${token}`,
      });
    }

    return { markdown: await deployInfrastructureGuidance(state) };
  });

/** Exported for tests: the guidance a given source engine is handed. */
export function deployInfrastructureGuidance(engine: SourceEngine): string {
  switch (engine) {
    case 'sqlserver':
      // Still the Oracle runbook for the shared CDK steps (they are the same
      // stacks and the same commands), but prefixed with the SQL Server
      // differences. Handing it over unannotated told a SQL Server reviewer to
      // have "Oracle licenses available (BYOL) if deploying to RDS BYOL" — a
      // licence model RDS for SQL Server does not offer, in a step whose whole
      // purpose is deploying what was recommended. SQL Server guidance of its
      // own is still owed; until then this says plainly which parts below do
      // not apply.
      return (
        SQLSERVER_DEPLOY_INFRASTRUCTURE_DIFFERENCES +
        ORACLE_DEPLOY_INFRASTRUCTURE_GUIDANCE
      );
    case 'oracle':
    default:
      return ORACLE_DEPLOY_INFRASTRUCTURE_GUIDANCE;
  }
}

const SQLSERVER_DEPLOY_INFRASTRUCTURE_DIFFERENCES = `# Deploy Infrastructure — SQL Server

> **Read this first.** The runbook below is written for Oracle. The CDK stacks,
> commands and deployment order are the same for SQL Server, but the
> engine-specific parts are not. Where the two disagree, this section wins.

## Licensing

- **Amazon RDS for SQL Server has no BYOL.** The two models are **License
  Included** and **Bring Your Own Media (BYOM)** — License Mobility under
  Software Assurance, where you supply the media and your own SQL Server
  licences. Ignore every "RDS BYOL" instruction below.
- **BYOM has an account prerequisite, and your account may not have it yet.**
  AWS publishes BYOM prices for Enterprise and Standard, which is what the
  assessment reads to decide eligibility — but
  \`DescribeOrderableDBInstanceOptions\` returns **no** BYOM options until the
  account has completed the own-media prerequisite with AWS, and until then a
  \`bring-your-own-media\` instance cannot actually be created. Confirm the
  prerequisite before deploying a BYOM stack; if it is outstanding, deploy
  License Included and switch later, or use RDS Custom for SQL Server, where
  own media has always been supported.
- **BYOM is not licence-free.** The SQL Server licence is yours, but the
  instance price still carries a per-vCPU **Windows** licence fee. That fee is
  why "optimise for licence cost" still changes the recommendation under BYOM,
  just by much less than under License Included.
- **None of the Oracle licensing arithmetic applies** — no Processor licences,
  no 2-vCPU-per-licence conversion, no Core Factor Table. SQL Server is licensed
  per core with a four-core minimum per instance, and Software Assurance is the
  precondition for BYOM rather than a cost optimisation.
- **Developer Edition** carries no SQL Server licence cost and the full
  Enterprise feature set, but it is **not licensed for production use** — expect
  it only on non-production records.

## Connectivity and endpoints

- The listener port is **1433**, not 1521. Every security-group and connectivity
  check below that names 1521 means 1433 here.
- Connect with **sqlcmd** or **SQL Server Management Studio**, not SQL*Plus or
  SQL Developer.

## Target preparation

- There are no tablespaces to pre-create and no \`rdsadmin\` package. Prepare the
  target with SQL Server equivalents: confirm the **server collation** (fixed at
  instance creation — it cannot be changed afterwards), create logins and
  database users, and grant the migration user the roles the chosen migration
  strategy needs.
- A native backup/restore migration uses the RDS stored procedures in \`msdb\`
  (\`rds_restore_database\`, \`rds_task_status\`) against the S3 bucket the
  migration stack creates — not Data Pump.

## Target-specific notes

- **RDS Custom for SQL Server** uses the \`custom-sqlserver-*\` engines. Unlike
  RDS Custom for Oracle (BYOL-only, your own media), RDS Custom for SQL Server
  also offers **License Included** from AWS-provided media, so a CEV built from
  your own installation media is required only for a BYOM or Developer target.
- **SQL Server on EC2** runs a **Windows Server** AMI with SQL Server installed
  by you — the Oracle Linux 8 AMI note below does not apply.

---

`;

const ORACLE_DEPLOY_INFRASTRUCTURE_GUIDANCE = `# Deploy Infrastructure

In this step you will deploy the AWS CDK infrastructure generated in the previous step. This provisions the target Oracle database environment (Amazon RDS for Oracle, RDS Custom for Oracle, or Oracle on EC2) along with the supporting network, security, and migration tooling resources.

---

## Before You Begin

Ensure you have the following ready:

- **AWS CLI** configured with credentials for the target AWS account and region
- **Node.js 18+** and **npm** installed (required for CDK)
- **AWS CDK CLI** installed: \`npm install -g aws-cdk\`
- Sufficient **IAM permissions** to create VPCs, EC2 instances, RDS instances, IAM roles, KMS keys, and S3 buckets
- **Write access to the Data Pump S3 bucket** from the host you will upload the dump from — this is a different principal from the credentials above, and this deployment does not grant it (Step 5)
- Your **Oracle license** available (BYOL) if deploying to RDS BYOL, RDS Custom, or EC2 targets
- **AWS Direct Connect** or VPN connectivity to your on-premises environment (required for the data migration step)

---

## Step 1: Review the Generated IaC

Navigate to the downloaded IaC project directory and review the generated CDK stacks before deploying:

\`\`\`bash edit
cd <your-iac-project-directory>
npm install
\`\`\`

The **Appendix** below lists the stacks the project contains.

> **Important:** Review \`src/main.ts\` to confirm the AWS account and region are correct for your deployment.

---

## Step 2: Bootstrap CDK (First Time Only)

If this is the first CDK deployment in this account/region, bootstrap the CDK toolkit:

\`\`\`bash edit
cdk bootstrap aws://<ACCOUNT_ID>/<REGION>
\`\`\`

---

## Step 3: Review the Deployment Plan

Preview what will be created before deploying:

\`\`\`bash
cdk diff
\`\`\`

Review the output carefully. Pay particular attention to:

- **RDS Custom for Oracle**: The generated stack uses \`custom-oracle-ee\` engine. You must have already created a **Custom Engine Version (CEV)** in your AWS account by uploading your Oracle installation media to S3. See [Creating a CEV for RDS Custom](https://docs.aws.amazon.com/AmazonRDS/latest/UserGuide/custom-cev.create.html).
- **RDS Custom**: The master password is set to \`CHANGE_ME_BEFORE_DEPLOY\` — update this in the stack or use AWS Secrets Manager before deploying.
- **EC2 Oracle**: The instance uses Oracle Linux 8 AMI. You will need to install Oracle Database software manually after the instance is running.
- **DMS replication instance**: Placeholder source/target endpoint credentials must be updated before the DMS task can run.

---

## Step 4: Deploy the Stacks

Deploy all stacks in dependency order:

\`\`\`bash
cdk deploy --all --require-approval broadening
\`\`\`

Or deploy individual stacks:

\`\`\`bash edit
# Deploy network first
cdk deploy <project>-network

# Then what the migration needs, including the Data Pump bucket the database reads
cdk deploy <project>-migration

# Then deploy the database
cdk deploy <project>-rds        # or <project>-rds-custom / <project>-ec2

# Then the migration tooling, where the project has it
cdk deploy <project>-migration-sync
\`\`\`

Deployment typically takes **10–30 minutes** depending on the target type (RDS instances take longer to provision than EC2).

---

## Step 5: Post-Deployment Verification

After deployment completes, verify the infrastructure:

### For Amazon RDS / RDS Custom for Oracle

1. Open the [Amazon RDS Console](https://console.aws.amazon.com/rds/) and confirm the DB instance status is **Available**
2. Note the **endpoint hostname** and **port** (default: 1521) — you will need these for the data migration step
3. Verify **Multi-AZ** is enabled if required for high availability
4. Confirm **storage encryption** is enabled (KMS key)
5. Check **automated backups** are configured with the correct retention period

### For Oracle on EC2

1. Open the [EC2 Console](https://console.aws.amazon.com/ec2/) and confirm the instance is **Running**
2. Verify the instance is accessible via **AWS Systems Manager Session Manager** (no SSH key required)
3. Connect to the instance and install Oracle Database software:
   \`\`\`bash edit
   aws ssm start-session --target <instance-id>
   \`\`\`
4. Note the **private IP address** for use in the data migration step

### For All Targets

- Verify the **VPC and security groups** allow connectivity from your on-premises network (port 1521 for Oracle)
- Confirm the **S3 bucket** for Data Pump files is created (if applicable) — and that the host you will upload the dump from can actually write to it. The stack grants that bucket only to the RDS instance and to MAT's own execution role; the upload host is your infrastructure, outside these stacks, so it needs ${DUMP_UPLOAD_GRANTS}. Add them under a policy name CloudFormation does not own. Confirm it here, not at upload time: for a database migrated with DataPump only, the application is already stopped by then, so an \`AccessDenied\` at upload makes that downtime longer. \`aws iam simulate-principal-policy\` answers it without writing anything.
- Verify the **DMS replication instance** is available (if applicable)
- **Populate the Source DB secret** (Hybrid execution mode only) — the deployment creates \`<project>-source-db-credentials\` holding placeholders (\`SOURCE_HOST_PLACEHOLDER\` and friends) and a generated password. MAT reads the Source connection from this secret only — **not** from the connection you entered in the Data Collector — so fill it in yourself with \`aws secretsmanager put-secret-value\`: \`{host, port, connectType, connectValue, username, password}\`, where \`connectType\` is \`SID\` or \`SERVICE_NAME\`, and the password goes on stdin, never on the command line. \`username\`/\`password\` are the DataPump-export user you create in "Stop the app and prepare the source DB" (DataPump) or "Keep the app up and log source changes" (DataPump + DMS); replace the generated password rather than adopting it. A redeploy never updates this secret, and one still holding placeholders fails the first export task, so it is worth doing now. DBA mode never reads it. The table on this page shows, for each Hybrid database, whether MAT finds it filled in.

---

## Step 6: Configure the Target Database

Before migrating data, prepare the target Oracle database:

1. **Connect to the target database** using SQL*Plus, SQL Developer, or another Oracle client
2. **Create tablespaces** matching the source database
3. **Create users and schemas** that will be migrated
4. **Grant required permissions** to the migration user
5. **Verify character set** matches the source database (critical — character set cannot be changed after creation)
6. **Verify time zone** matches the source database

For Amazon RDS for Oracle, use the \`rdsadmin\` package for administrative tasks that require SYSDBA privileges.

---

## Rollback

If deployment fails or you need to tear down the infrastructure:

\`\`\`bash
cdk destroy --all
\`\`\`

> **Note:** RDS instances are deployed with \`deletionProtection: true\` and \`removalPolicy: SNAPSHOT\`. You must manually disable deletion protection in the RDS console before \`cdk destroy\` can remove the database instance. Destroying the stacks also deletes the Data Pump bucket with every file in it.
${END_OF_SECTIONS}
When the target infrastructure is deployed and verified, click **Proceed** to continue to the Data Migration step.

## Appendix

### The stacks

- \`<project>-network\`: The VPC, its subnets and the database's security group, with a NAT gateway where the migration tooling or an EC2 target needs one.
- \`<project>-migration\`: What only the migration needs, deployed before the target database stack and deleted after the release:
  - MAT's execution role;
  - the S3 bucket for Data Pump, and the role the RDS instance reads it with;
  - the Source DB secret;
  - MAT's network path to the database.
- \`<project>-rds\`, \`<project>-rds-custom\` or \`<project>-ec2\`: The target Oracle database instance and its admin secret.
- \`<project>-migration-sync\`: Migration tooling that needs the target database, where the migration has any: the DMS replication instance, GoldenGate hub or XTTS staging instance, depending on your migration method. Deployed after the target database stack, and deleted after the release, before \`<project>-migration\`.

### Licensing reminder

- **RDS License Included (SE2)**: No separate Oracle license required — licensing is included in the hourly instance cost
- **RDS BYOL / RDS Custom / EC2**: You must apply your existing Oracle licenses. Under Oracle's cloud licensing policy for AWS:
  - With multi-threading enabled: **2 vCPUs = 1 Oracle Processor license**
  - Standard Edition 2: maximum **8 vCPUs** per instance
  - The Oracle Processor Core Factor Table does **not** apply in cloud environments
- Use **AWS License Manager** to track Oracle license usage
`;

/**
 * Proceed with the deploy-infrastructure task, completing it successfully.
 */
export const proceedDeployInfrastructure = publicProcedure
  .input(TaskTokenInputSchema)
  .output(ProceedDeployInfrastructureOutputSchema)
  .mutation(async (opts) => {
    const { token } = opts.input;

    const state = await readTaskState(token).catch(() => {
      throw new TRPCError({
        code: 'NOT_FOUND',
        message: `Deploy Infrastructure task not found for token: ${token}`,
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

    console.log(`[DeployInfrastructure] Proceeded for token ${token}`);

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
          `[DeployInfrastructure] Callback failed for token ${token}: ${response.status} ${response.statusText}`,
        );
      } else {
        console.log(
          `[DeployInfrastructure] Callback successful for token ${token}`,
        );
      }
    } catch (error) {
      console.error(
        `[DeployInfrastructure] Callback error for token ${token}:`,
        error,
      );
    }

    return { success: true };
  });
