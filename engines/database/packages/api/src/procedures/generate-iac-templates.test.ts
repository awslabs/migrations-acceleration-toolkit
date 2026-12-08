/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
/**
 * Smoke tests that render the DMS/DataPump CDK templates (EJS) across the
 * Hybrid/DBA x Worker Option A/B/C matrix and check the output
 * is syntactically valid TypeScript (via the TypeScript parser, same as
 * generateCdkProject's own Prettier formatting step). This does NOT run
 * `cdk synth` — that requires installing aws-cdk-lib inside each generated
 * project.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { promises as fs } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';
import { randomUUID } from 'crypto';
import ts from 'typescript';
import {
  dmsTaskResourceIdentifier,
  generateCdkProject,
  sanitizeProjectName,
  stackLayout,
  type IacTarget,
} from './generate-iac.js';
import type { IInventoryRecord } from '../schema/inventory.js';
import { iacContext } from './generate-iac.test-support.js';
import { ENGINE_PROFILES, resolveEngineProfile } from './engine-profiles.js';
import {
  landingBucketKeyAlias,
  landingBucketName,
  s3BackupKeySecretName,
} from '../execution-runtime/landing-bucket.js';
import {
  dmsSourceSecretName,
  sourceDbSecretName,
} from '../execution-runtime/source-db-secret.js';
import { targetDbSecretName } from '../execution-runtime/target-db-secret.js';
import {
  BACKUP_UPLOAD_ROLE_PREFIX,
  BACKUP_WRITER_USER_PREFIX,
  EXECUTOR_ROLE_PREFIX,
  RDS_S3_ROLE_PREFIX,
  scopedRoleName,
} from '../execution-runtime/project-scoped-names.js';

const TEMPLATES_DIR = join(
  __dirname,
  '..',
  'templates',
  'generate-iac',
  'cdk-ts',
);

function makeRecord(
  overrides: Partial<IInventoryRecord> = {},
): IInventoryRecord {
  return {
    dbIdentifier: 'db-1',
    clusterName: 'cluster-1',
    dbEngineVersion: '19.0',
    dbEngineEdition: 'Enterprise',
    nodeCount: 1,
    pdbCount: 1,
    sgaPgaTotalGb: 8,
    storageAllocatedGb: 100,
    storageUsedGb: 50,
    tableCount: 10,
    viewCount: 5,
    indexCount: 20,
    storedProcCount: 3,
    functionCount: 2,
    triggerCount: 1,
    tablesWithoutPk: 0,
    featureUsage: [],
    dbLinkCount: 0,
    saPrivilegeCount: 0,
    jobCount: 0,
    biComponents: [],
    haSetup: 'none',
    eeFeatureUsage: [],
    clusterVcpuCount: 4,
    clusterTotalMemoryGb: 16,
    clusterFreeMemoryGb: 8,
    clusterTotalStorageGb: 200,
    clusterCpuAvgP99: 0.5,
    clusterCpuMaxP90: 0.7,
    clusterIopsAvgP99: 100,
    clusterIopsMaxP50: 80,
    clusterThroughputAvgP99: 50,
    clusterThroughputMaxP50: 40,
    clusterNetThroughputAvg: 10,
    clusterNetThroughputMax: 20,
    dbRedoRateAvgP99: 5,
    dbRedoRateMaxP50: 3,
    targetAWSRegion: 'us-east-1',
    included: true,
    assessmentStatus: 'success',
    recTargetPlatform: 'rds-byol',
    recEdition: 'enterprise-edition',
    recTargetVersion: 19,
    recInstanceType: 'db.r5.large',
    recMigrationStrategy: 'oracle-data-pump-and-aws-dms',
    ...overrides,
  } as unknown as IInventoryRecord;
}

/** Fully assert a context matches the shape generateCdkProject expects,
 * bypassing buildIacGenerationContext so each matrix cell can be
 * constructed directly without an execution-settings round trip. */
function makeContext(overrides: Record<string, unknown>) {
  const projectName = (overrides.projectName as string) ?? 'test-project';
  const context = {
    projectName,
    // Derived the same way buildIacGenerationContext derives them, so a
    // template that rebuilds a role name out of projectName instead of using
    // these variables shows up as a mismatch rather than passing by accident.
    executorRoleName: scopedRoleName(EXECUTOR_ROLE_PREFIX, projectName),
    dmsTaskResourceIdentifier: dmsTaskResourceIdentifier(projectName),
    backupUploadRoleName: scopedRoleName(
      BACKUP_UPLOAD_ROLE_PREFIX,
      projectName,
    ),
    usesNativeBackup: false,
    needsBackupUploadRole: false,
    backupToS3: false,
    backupWriterUserName: scopedRoleName(
      BACKUP_WRITER_USER_PREFIX,
      projectName,
    ),
    rdsS3RoleName: scopedRoleName(RDS_S3_ROLE_PREFIX, projectName),
    landingBucketName: landingBucketName(projectName, '${this.account}'),
    landingBucketKeyAlias: landingBucketKeyAlias(projectName),
    sourceDbSecretName: sourceDbSecretName(projectName),
    targetDbSecretName: targetDbSecretName(projectName),
    s3BackupKeySecretName: s3BackupKeySecretName(projectName),
    dbIdentifier: 'db-1',
    sourceServiceName: 'DB1',
    sourceIsCdb: false,
    region: 'us-east-1',
    sourceEngine: 'oracle',
    engineLabel: 'Oracle',
    target: 'rds',
    targetVersion: 19,
    customEngine: 'custom-oracle-ee',
    dbPort: 1521,
    vpcCidr: '10.1.0.0/16',
    matVpcCidr: undefined,
    targetConnection: 'client-vpn',
    databaseSubnetGroup: 'Isolated',
    clientVpnCidr: '172.16.4.0/22',
    dms: ENGINE_PROFILES.oracle.dms,
    dmsSourceSecretName: dmsSourceSecretName(projectName),
    customerDms: undefined,
    isUpgradeRequired: false,
    instanceType: 'db.r5.large',
    ec2InstanceType: 'r5.large',
    storageType: 'gp3',
    totalStorageGiB: 100,
    primaryStorageGiB: 100,
    maxAllocatedStorageGiB: undefined,
    primaryIops: undefined,
    primaryThroughputMBps: undefined,
    additionalVolumes: [],
    vCPU: 4,
    memoryGiB: 32,
    edition: 'enterprise-edition',
    cdkEngine:
      'rds.DatabaseInstanceEngine.oracleEe({ version: rds.OracleEngineVersion.VER_19 })',
    licenseModel: 'rds.LicenseModel.BRING_YOUR_OWN_LICENSE',
    licenseModelLabel: 'Bring Your Own License',
    targetServiceName: 'ORCL',
    multiAz: false,
    readReplica: false,
    migrationStrategy: 'oracle-data-pump-and-aws-dms',
    dmsRunBy: 'mat',
    needsGoldenGate: false,
    needsStagingEc2: false,
    migrationId: '00000000-0000-0000-0000-000000000000',
    executionMode: 'hybrid',
    workerPlacement: 'option-a',
    externalId: 'ext-id-1',
    matAwsAccountId: '111122223333',
    ruMismatchWarning: undefined,
    needsSourceDbSecret: true,
    needsVpcWorker: true,
    workerEphemeral: false,
    createDmsAccountRoles: true,
    migrationSchemas: ['MATSCHEMA', 'MATSCHEMA2'],
    ...overrides,
  };
  const { profile } = resolveEngineProfile(context.sourceEngine as string);
  return {
    ...context,
    ...stackLayout(projectName, context.region, context.target, context),
    rdsIntegration: profile.rdsIntegration,
    sourceDbSecret: profile.sourceDbSecret,
  };
}

/** The context Generate IaC builds for a SQL Server server MAT backs up and restores. */
function sqlServerContext(settings: Parameters<typeof iacContext>[1] = {}) {
  return iacContext(
    makeRecord({
      dbIdentifier: 'test-project',
      sourceEngine: 'sqlserver',
      dbEngineVersion: '15.0',
      recTargetPlatform: 'rds-li',
      recEdition: 'standard-edition',
      recTargetVersion: 15,
      recMigrationStrategy: 'native-backup-restore',
    }),
    { executionMode: 'hybrid', ...settings },
  );
}

/** Recursively assert every .ts file under `dir` parses without syntax
 * errors (TypeScript's own parser, same signal Prettier's typescript
 * parser would catch). */
async function assertAllTsFilesParse(dir: string): Promise<void> {
  const entries = await fs.readdir(dir, { withFileTypes: true });
  for (const entry of entries) {
    const fullPath = join(dir, entry.name);
    if (entry.isDirectory()) {
      await assertAllTsFilesParse(fullPath);
    } else if (entry.name.endsWith('.ts')) {
      const content = await fs.readFile(fullPath, 'utf-8');
      const sourceFile = ts.createSourceFile(
        entry.name,
        content,
        ts.ScriptTarget.Latest,
        false,
        ts.ScriptKind.TS,
      );
      const diagnostics = (
        sourceFile as unknown as { parseDiagnostics?: ts.Diagnostic[] }
      ).parseDiagnostics;
      if (diagnostics && diagnostics.length > 0) {
        const messages = diagnostics
          .map((d) => ts.flattenDiagnosticMessageText(d.messageText, '\n'))
          .join('; ');
        throw new Error(`Syntax error(s) in ${fullPath}: ${messages}`);
      }
    }
  }
}

interface IPolicyStatement {
  actions: string[];
  resources: string[];
}

/** The actions and resources of each IAM policy statement in a generated stack. */
function policyStatements(source: string): IPolicyStatement[] {
  return [
    ...source.matchAll(/new iam\.PolicyStatement\(\{([\s\S]*?)\}\)/g),
  ].map(([, body]) => ({
    actions: [
      ...(/actions: \[([^\]]*)\]/.exec(body)?.[1] ?? '').matchAll(/'([^']+)'/g),
    ].map(([, action]) => action),
    resources: (/resources: \[([^\]]*)\]/.exec(body)?.[1] ?? '')
      .split(',')
      .map((resource) => resource.trim())
      .filter(Boolean),
  }));
}

/** `source` from `start` up to the next `end`. */
function between(source: string, start: string, end: string): string {
  const from = source.indexOf(start);
  expect(from, start).toBeGreaterThanOrEqual(0);
  return source.slice(from, source.indexOf(end, from));
}

/** A call or `new` in a generated file: what it calls, and its arguments. */
interface ISourceCall {
  call: string;
  args: unknown[];
}

/**
 * What a generated expression writes: a literal, array or object as its value,
 * a call or `new` as an ISourceCall, and anything else as its source.
 */
function sourceValue(node: ts.Node): unknown {
  if (ts.isStringLiteralLike(node)) return node.text;
  if (ts.isNumericLiteral(node)) return Number(node.text);
  if (node.kind === ts.SyntaxKind.TrueKeyword) return true;
  if (node.kind === ts.SyntaxKind.FalseKeyword) return false;
  if (ts.isParenthesizedExpression(node) || ts.isAsExpression(node)) {
    return sourceValue(node.expression);
  }
  if (ts.isArrayLiteralExpression(node)) return node.elements.map(sourceValue);
  if (ts.isObjectLiteralExpression(node)) {
    return Object.fromEntries(
      node.properties.map((property) =>
        ts.isPropertyAssignment(property) &&
        !ts.isComputedPropertyName(property.name)
          ? [property.name.text, sourceValue(property.initializer)]
          : [property.getText(), property.getText()],
      ),
    );
  }
  if (ts.isCallExpression(node) || ts.isNewExpression(node)) {
    return {
      call: node.expression.getText(),
      args: (node.arguments ?? []).map(sourceValue),
    };
  }
  return node.getText();
}

/** Every node of a generated file, each before the ones inside it. */
function nodesOf(source: string): ts.Node[] {
  const nodes: ts.Node[] = [];
  const visit = (node: ts.Node): void => {
    nodes.push(node);
    ts.forEachChild(node, visit);
  };
  visit(
    ts.createSourceFile('generated.ts', source, ts.ScriptTarget.Latest, true),
  );
  return nodes;
}

function callsIn(source: string): ISourceCall[] {
  return nodesOf(source)
    .filter((node) => ts.isCallExpression(node) || ts.isNewExpression(node))
    .map((node) => sourceValue(node) as ISourceCall);
}

/** The props of what a generated file creates with this id. */
function propsOf(source: string, id: string): Record<string, unknown> {
  const created = callsIn(source).find(({ args }) => args.includes(id));
  expect(created, id).toBeDefined();
  return (created?.args[created.args.indexOf(id) + 1] ?? {}) as Record<
    string,
    unknown
  >;
}

/** What a generated file sets `property` of, and to what. */
function assignmentsTo(
  source: string,
  property: string,
): Array<{ of: unknown; value: unknown }> {
  return nodesOf(source).flatMap((node) =>
    ts.isBinaryExpression(node) &&
    node.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
    ts.isPropertyAccessExpression(node.left) &&
    node.left.name.text === property
      ? [
          {
            of: sourceValue(node.left.expression),
            value: sourceValue(node.right),
          },
        ]
      : [],
  );
}

/** What a generated file initialises the variable `name` to. */
function initializerOf(source: string, name: string): unknown {
  const declaration = nodesOf(source).find(
    (node): node is ts.VariableDeclaration =>
      ts.isVariableDeclaration(node) && node.name.getText() === name,
  );
  expect(declaration, name).toBeDefined();
  return declaration?.initializer && sourceValue(declaration.initializer);
}

/** The part of a generated migration stack that builds MAT's executor role. */
function executorRoleSource(migrationStack: string): string {
  return between(
    migrationStack,
    "'MatMigrationExecutorRole'",
    "new s3.Bucket(this, 'LandingBucket'",
  );
}

/** Writes to the backup folders of the landing bucket, and reads nothing. */
function expectBackupsOnly(statements: IPolicyStatement[]): void {
  expect(statements.length).toBeGreaterThan(0);
  for (const { actions, resources } of statements) {
    expect(actions).not.toContain('s3:GetObject');
    for (const resource of resources) {
      expect(resource).toMatch(
        /^landingBucket\.(bucketArn|arnForObjects\('(\*\/full|\*\/logs|mat-check)\/\*'\))$/,
      );
    }
  }
}

describe('generateCdkProject template smoke test', () => {
  let tmpDir: string;

  beforeEach(async () => {
    tmpDir = join(tmpdir(), 'mat-db-test-' + randomUUID());
    process.env.TEMPLATES_DIR = TEMPLATES_DIR;
  });

  afterEach(async () => {
    vi.unstubAllEnvs();
    delete process.env.TEMPLATES_DIR;
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  /** Renders the project for `context`, checks it parses, and reads its files. */
  async function renderProject(context: object) {
    const projectDir = join(tmpDir, randomUUID());
    await generateCdkProject(projectDir, context as never);
    await assertAllTsFilesParse(projectDir);
    return (file: string) => fs.readFile(join(projectDir, file), 'utf-8');
  }

  async function renderSyncStack(overrides: Record<string, unknown>) {
    return (await renderProject(makeContext(overrides)))(
      'src/stacks/migration-sync-stack.ts',
    );
  }

  const matrix: Array<{
    name: string;
    overrides: Record<string, unknown>;
  }> = [
    {
      name: 'Hybrid / Option B',
      overrides: {
        executionMode: 'hybrid',
        workerPlacement: 'option-b',
        needsSourceDbSecret: true,
        needsVpcWorker: true,
        workerEphemeral: true,
      },
    },
    {
      name: 'DBA / Option C',
      overrides: {
        executionMode: 'dba',
        workerPlacement: 'option-c',
        needsSourceDbSecret: false,
        needsVpcWorker: false,
        workerEphemeral: false,
      },
    },
    {
      name: 'Hybrid / Option A',
      overrides: {
        executionMode: 'hybrid',
        workerPlacement: 'option-a',
        needsSourceDbSecret: true,
        needsVpcWorker: true,
        workerEphemeral: false,
      },
    },
    {
      name: 'DataPump only',
      overrides: {
        migrationStrategy: 'oracle-data-pump',
        dmsRunBy: undefined,
        needsSourceDbSecret: false,
        needsVpcWorker: false,
        workerEphemeral: false,
      },
    },
    {
      // DataPump alone in Hybrid mode still needs the Source DB secret and
      // the executor role (needsSourceDbSecret is not gated by DMS).
      name: 'DataPump only / Hybrid',
      overrides: {
        migrationStrategy: 'oracle-data-pump',
        dmsRunBy: undefined,
        executionMode: 'hybrid',
        needsSourceDbSecret: true,
        needsVpcWorker: false,
        workerEphemeral: false,
      },
    },
  ];

  for (const { name, overrides } of matrix) {
    it(`renders syntactically valid TypeScript for ${name}`, async () => {
      await renderProject(makeContext(overrides));
    });
  }

  // The platform/license split renamed the RDS target from `rds-li`/`rds-byol`
  // to plain `rds`. main.ts.template gates the RdsStack import *and* its
  // instantiation on that value, and generateCdkProject deletes the Custom and
  // EC2 stacks for an RDS target — so a stale condition yields a CDK app that
  // compiles, passes the syntax smoke test, and deploys no database at all.
  it('imports and instantiates RdsStack for an rds target', async () => {
    const context = makeContext({ target: 'rds' });
    const projectDir = join(tmpDir, 'project');
    await generateCdkProject(projectDir, context as never);

    const main = await fs.readFile(join(projectDir, 'src/main.ts'), 'utf-8');
    expect(main).toContain("import { RdsStack } from './stacks/rds-stack'");
    expect(main).toMatch(/new RdsStack\(/);
    // The stack file the import resolves to must survive the target-based prune.
    await expect(
      fs.readFile(join(projectDir, 'src/stacks/rds-stack.ts'), 'utf-8'),
    ).resolves.toBeTruthy();
  });

  // `licenseModel` carries a raw TypeScript expression, and SQL Server BYOM has
  // no `rds.LicenseModel` member so it is rendered as a quoted cast. EJS escapes
  // `<%= %>` by default, which turned the quotes into `&#39;` and produced a
  // project that does not compile — invisible to a parse-only check because the
  // entity is still a valid identifier sequence in that position.
  it('renders the licenseModel expression unescaped, including the BYOM cast', async () => {
    const context = makeContext({
      target: 'rds',
      licenseModel: "'bring-your-own-media' as rds.LicenseModel",
    });
    const projectDir = join(tmpDir, 'project');
    await generateCdkProject(projectDir, context as never);

    const stack = await fs.readFile(
      join(projectDir, 'src/stacks/rds-stack.ts'),
      'utf-8',
    );
    expect(stack).toContain(
      "licenseModel: 'bring-your-own-media' as rds.LicenseModel,",
    );
    expect(stack).not.toContain('&#39;');
  });

  // The README is generated from the same context as the code, and it had the
  // same two faults: a stale `rds-li`/`rds-byol` condition left the RDS stack
  // out of its stack table for every RDS deployment, and it printed the raw CDK
  // expression (HTML-escaped) where a licence name belonged.
  it('documents the RDS stack and names the licence in prose', async () => {
    const context = makeContext({
      target: 'rds',
      licenseModel: "'bring-your-own-media' as rds.LicenseModel",
      licenseModelLabel: 'Bring Your Own Media',
    });
    const projectDir = join(tmpDir, 'project');
    await generateCdkProject(projectDir, context as never);

    const readme = await fs.readFile(join(projectDir, 'README.md'), 'utf-8');
    expect(readme).toMatch(/`test-project-rds`: RDS Oracle instance/);
    expect(readme).toContain('Bring Your Own Media');
    // No TypeScript, and no HTML entities, in the prose.
    expect(readme).not.toContain('as rds.LicenseModel');
    expect(readme).not.toContain('&#39;');
  });

  // Route B's `rdsadmin_s3_tasks.download_from_s3` needs BOTH the
  // S3_INTEGRATION option group AND an IAM role associated with the DB
  // instance under featureName S3_INTEGRATION. The option group alone gives
  // RDS no credential for the landing bucket, so Import fails at runtime — a
  // gap that renders as perfectly valid TypeScript, hence these assertions
  // rather than a syntax-only check.
  it('associates the S3 integration role with the DB instance', async () => {
    const read = await renderProject(makeContext({}));

    const rdsStack = await read('src/stacks/rds-stack.ts');
    expect(rdsStack).toContain('S3_INTEGRATION');
    expect(rdsStack).toContain('associatedRoles');
    expect(rdsStack).toContain('rdsS3Role.roleArn');
    expect(rdsStack).not.toContain('EFS_INTEGRATION');

    // The role the RDS stack names is the one the migration stack creates,
    // which is deployed first.
    const rdsS3RoleName = scopedRoleName(RDS_S3_ROLE_PREFIX, 'test-project');
    expect(initializerOf(rdsStack, 'rdsS3Role')).toEqual({
      call: 'iam.Role.fromRoleName',
      args: ['this', 'RdsS3IntegrationRole', rdsS3RoleName],
    });
    const migrationStack = await read('src/stacks/migration-stack.ts');
    expect(propsOf(migrationStack, 'RdsS3IntegrationRole')).toMatchObject({
      roleName: rdsS3RoleName,
    });
    const main = await read('src/main.ts');
    expect(main).toContain('databaseStack.addDependency(migrationStack)');
  });

  // Building the class from CDK's InstanceClass/InstanceSize enums dropped
  // `.tpc2.mem2x`: the stack created db.r5.xlarge, half the memory sized.
  it('creates the recommended instance class whole, optimized CPU included', async () => {
    const read = await renderProject(
      makeContext({
        instanceType: 'db.r5.xlarge.tpc2.mem2x',
        ec2InstanceType: 'r5.xlarge.tpc2.mem2x',
        readReplica: true,
      }),
    );
    const rdsStack = await read('src/stacks/rds-stack.ts');
    expect(rdsStack).not.toContain('InstanceType.of(');
    expect(
      rdsStack.match(/new ec2\.InstanceType\('r5\.xlarge\.tpc2\.mem2x'\)/g),
    ).toHaveLength(2);
    expect(await read('README.md')).toContain('`db.r5.xlarge.tpc2.mem2x`');
  });

  it('turns storage autoscaling on only when given a threshold', async () => {
    const withThreshold = await renderProject(
      makeContext({ maxAllocatedStorageGiB: 200 }),
    );
    expect(
      propsOf(await withThreshold('src/stacks/rds-stack.ts'), 'db-1'),
    ).toMatchObject({
      allocatedStorage: 100,
      maxAllocatedStorage: 200,
    });
    const readmeWith = await withThreshold('README.md');
    expect(readmeWith).toContain('`up to 200 GiB`');
    // The DataPump section counts on autoscaling only where it is on.
    expect(readmeWith).toContain(
      'Storage autoscaling (up to 200 GiB) can grow the instance',
    );
    expect(readmeWith).not.toContain('Storage autoscaling is not on');

    const without = await renderProject(
      makeContext({ storageType: 'io2', maxAllocatedStorageGiB: undefined }),
    );
    expect(await without('src/stacks/rds-stack.ts')).not.toContain(
      'maxAllocatedStorage',
    );
    const readmeWithout = await without('README.md');
    expect(readmeWithout).toMatch(/Storage autoscaling\*\* \| off/);
    expect(readmeWithout).toContain(
      'Storage autoscaling is not on for this instance',
    );
    expect(readmeWithout).not.toContain('can grow the instance');
  });

  // Oracle passwords are at most 30 characters; Secrets Manager generates 32.
  it('generates Source passwords Oracle accepts', async () => {
    const read = await renderProject(makeContext({}));
    expect(
      propsOf(
        await read('src/stacks/migration-stack.ts'),
        'SourceDbCredentials',
      ),
    ).toMatchObject({ generateSecretString: { passwordLength: 30 } });
    expect(
      propsOf(
        await read('src/stacks/migration-sync-stack.ts'),
        'DmsSourceCredentials',
      ),
    ).toMatchObject({ generateSecretString: { passwordLength: 30 } });
  });

  // Measured on a DataPump + DMS deploy: with the migration stack ahead of the
  // RDS stack, its DMS Target endpoint was created before the
  // `<project>-target-db-credentials` secret it names, and the stack failed
  // with `SecretsManagerSecretId is invalid`. The name carries no ordering, so
  // the dependency has to be declared.
  it('deploys the migration-sync stack after the RDS stack', async () => {
    const main = await (await renderProject(makeContext({})))('src/main.ts');
    expect(main).toContain('migrationSyncStack.addDependency(databaseStack)');
  });

  // The two DMS service roles have AWS-fixed names. Owning them as `iam.Role`
  // made a second DataPump + DMS project in one account fail with
  // `already exists`; they are ensured (create-if-absent, never deleted).
  // DMS caps a ResourceIdentifier at 31 characters, and `-cdc-only` takes 9.
  it('gives the CDC task the computed ResourceIdentifier, not one rebuilt from projectName', async () => {
    const projectName = 'prodcdb-sales-report-pdb';
    const migrationSyncStack = await renderSyncStack({ projectName });
    expect(migrationSyncStack).toContain(
      `resourceIdentifier: '${dmsTaskResourceIdentifier(projectName)}'`,
    );
    expect(migrationSyncStack).not.toContain(`'${projectName}-cdc-only'`);
  });

  it('ensures the DMS account roles in the migration stack, which deploys first, instead of owning them', async () => {
    const project = await renderProject(makeContext({}));
    const migrationStack = await project('src/stacks/migration-stack.ts');
    expect(migrationStack).not.toMatch(
      /roleName: 'dms-(vpc|cloudwatch-logs)-role'/,
    );
    expect(migrationStack).toContain("'dms-vpc-role'");
    expect(migrationStack).toContain("'dms-cloudwatch-logs-role'");
    expect(migrationStack).toContain("action: 'CreateRole'");
    expect(migrationStack).toContain(
      "ignoreErrorCodesMatching: 'EntityAlreadyExists'",
    );
    expect(migrationStack).toContain("action: 'AttachRolePolicy'");
    // Deleting one project must not take the roles from the others.
    expect(migrationStack).not.toMatch(/onDelete\s*:/);
    expect(await project('src/stacks/migration-sync-stack.ts')).not.toContain(
      'ensureDmsAccountRole',
    );
    expect(await project('src/main.ts')).toContain(
      'migrationSyncStack.addDependency(migrationStack)',
    );
  });

  it.each(['migration-stack', 'migration-sync-stack'])(
    'leaves the DMS account roles out of the %s when told to skip them',
    async (stack) => {
      const rendered = await (
        await renderProject(makeContext({ createDmsAccountRoles: false }))
      )(`src/stacks/${stack}.ts`);
      expect(rendered).not.toContain('ensureDmsAccountRole');
      expect(rendered).not.toContain('custom-resources');
    },
  );

  it('warns before the backups in the bucket go only in a project restored from them', async () => {
    const readme = async (recMigrationStrategy: string) =>
      (
        await renderProject(
          iacContext(
            makeRecord({
              dbIdentifier: 'test-project',
              sourceEngine: 'sqlserver',
              dbEngineVersion: '15.0',
              recTargetPlatform: 'rds-custom',
              recTargetVersion: 15,
              recMigrationStrategy,
              migrationDatabases: ['Sales'],
            }),
            { executionMode: 'hybrid' },
          ),
        )
      )('README.md');

    expect(await readme('native-backup-restore')).toContain(
      "MAT's **Clean up** page",
    );
    expect(await readme('native-backup-restore-dms')).not.toContain(
      "MAT's **Clean up** page",
    );
  });

  it('generates a SQL Server server migrated with DMS with no schemas, task or worker', async () => {
    const syncStack = await (
      await renderProject(
        iacContext(
          makeRecord({
            sourceEngine: 'sqlserver',
            recMigrationStrategy: 'native-backup-restore-dms',
            migrationSchemas: [],
            migrationDatabases: ['Sales'],
          }),
          { workerPlacement: 'option-a' },
        ),
      )
    )('src/stacks/migration-sync-stack.ts');

    expect(syncStack).toContain('new dms.CfnEndpoint(');
    expect(syncStack).not.toContain('CfnReplicationTask');
    expect(syncStack).not.toContain('ecs.');
  });

  it('restores SQL Server backups through the option group, with a role that can only read the bucket', async () => {
    const read = await renderProject(sqlServerContext());

    const rdsStack = await read('src/stacks/rds-stack.ts');
    expect(
      propsOf(rdsStack, 'BackupRestoreOptionGroup').configurations,
    ).toEqual([
      {
        name: 'SQLSERVER_BACKUP_RESTORE',
        settings: { IAM_ROLE_ARN: 'rdsS3Role.roleArn' },
      },
    ]);
    const instance = propsOf(rdsStack, 'test-project');
    expect(instance).toMatchObject({ optionGroup: 'optionGroup' });
    expect(instance).not.toHaveProperty('associatedRoles');
    expect(
      callsIn(await read('src/stacks/migration-stack.ts'))
        .filter(({ args }) => args.includes('rdsS3Role'))
        .map(({ call }) => call),
    ).toEqual(['landingBucket.grantRead']);
  });

  // MAT deletes no backup: the restores still need them, and so may the customer's own backup policy.
  it('lets whoever uploads the backups write them, but never read or delete them', async () => {
    const read = await renderProject(sqlServerContext());

    const upload = policyStatements(
      between(
        await read('src/stacks/migration-stack.ts'),
        "'BackupUploadRole'",
        "'BackupUploadRoleArn'",
      ),
    );
    expectBackupsOnly(upload);
    expect(upload.flatMap(({ actions }) => actions)).not.toContain(
      's3:DeleteObject',
    );
  });

  // What to keep is the customer's call, so nothing expires a backup or its earlier versions.
  it('keeps every version of every file in the landing bucket until the stack is deleted', async () => {
    const read = await renderProject(sqlServerContext());

    const bucket = propsOf(
      await read('src/stacks/migration-stack.ts'),
      'LandingBucket',
    );
    expect(bucket.versioned).toBe(true);
    expect(
      (bucket.lifecycleRules as Record<string, unknown>[])
        .flatMap(Object.keys)
        .filter((rule) => /^(expiration|noncurrentVersion)/.test(rule)),
    ).toEqual([]);
  });

  it('gives SQL Server backing up straight to S3 a key that can only write the backups, and no key otherwise', async () => {
    const read = await renderProject(
      sqlServerContext({ nativeBackup: { backupTo: 's3' } }),
    );

    const writer = policyStatements(
      between(
        await read('src/stacks/migration-stack.ts'),
        "new iam.User(this, 'BackupWriter'",
        'new iam.AccessKey',
      ),
    );
    expectBackupsOnly(writer);
    expect(writer.flatMap(({ actions }) => actions)).not.toContain(
      's3:DeleteObject',
    );

    const diskOnly = await renderProject(sqlServerContext());
    expect(await diskOnly('src/stacks/migration-stack.ts')).not.toContain(
      'iam.AccessKey',
    );
  });

  it("admits MAT's VPC to the database's port only where MAT has one, which a peering can't do without", async () => {
    const renderMigrationStack = async () =>
      (await renderProject(sqlServerContext()))(
        'src/stacks/migration-stack.ts',
      );
    vi.stubEnv('MAT_VPC_CIDR', '10.0.0.0/16');
    expect(propsOf(await renderMigrationStack(), 'MatIngress')).toEqual({
      groupId: 'props.securityGroup.securityGroupId',
      ipProtocol: 'tcp',
      fromPort: 1433,
      toPort: 1433,
      cidrIp: '10.0.0.0/16',
      description: 'MAT, over VPC peering',
    });

    vi.stubEnv('MAT_VPC_CIDR', '');
    expect(
      callsIn(await renderMigrationStack()).filter(({ args }) =>
        args.includes('MatIngress'),
      ),
    ).toEqual([]);

    vi.stubEnv('AWS_DEPLOYMENT', '1');
    expect(() => sqlServerContext()).toThrow('MAT_VPC_CIDR');
  });

  it('creates a SQL Server source login secret that verifies the certificate, which only the executor role can read', async () => {
    const read = await renderProject(sqlServerContext());

    const migrationStack = await read('src/stacks/migration-stack.ts');
    expect(propsOf(migrationStack, 'SourceDbCredentials')).toMatchObject({
      generateSecretString: {
        secretStringTemplate: {
          call: 'JSON.stringify',
          args: [expect.objectContaining({ trustServerCertificate: false })],
        },
      },
    });
    expect(
      callsIn(migrationStack).filter(({ call }) =>
        call.startsWith('sourceDbSecret.grant'),
      ),
    ).toEqual([]);
    const secretRead = policyStatements(
      executorRoleSource(migrationStack),
    ).find(({ resources }) =>
      resources.some((resource) =>
        resource.includes('test-project-source-db-credentials'),
      ),
    );
    expect(secretRead).toEqual({
      actions: [
        'secretsmanager:GetSecretValue',
        'secretsmanager:DescribeSecret',
      ],
      resources: [
        '`arn:aws:secretsmanager:*:*:secret:test-project-source-db-credentials-*`',
      ],
    });
  });

  it("lets only TLS, this account's RDS and the project's executor role at the landing bucket", async () => {
    const read = await renderProject(sqlServerContext());

    const migrationStack = await read('src/stacks/migration-stack.ts');
    expect(propsOf(migrationStack, 'LandingBucket')).toMatchObject({
      enforceSSL: true,
    });
    expect(propsOf(migrationStack, 'RdsS3IntegrationRole').assumedBy).toEqual({
      call: 'iam.ServicePrincipal',
      args: [
        'rds.amazonaws.com',
        {
          conditions: {
            StringEquals: { 'aws:SourceAccount': 'this.account' },
            ArnLike: { 'aws:SourceArn': expect.anything() },
          },
        },
      ],
    });
    expect(
      policyStatements(executorRoleSource(migrationStack))
        .filter(({ actions }) =>
          actions.some((action) => action.startsWith('s3:')),
        )
        .flatMap(({ resources }) => resources),
    ).toEqual(['`arn:aws:s3:::test-project-landing-${this.account}`']);
  });

  // Broad S3 access in the target account reads nothing in the bucket without
  // its key.
  it('encrypts the landing bucket with a key of its own, granted only to those that read or write the bucket', async () => {
    const migrationStackOf = async (context: object) =>
      (await renderProject(context))('src/stacks/migration-stack.ts');
    const projects = {
      sqlServerFromDisk: await migrationStackOf(sqlServerContext()),
      sqlServerToS3: await migrationStackOf(
        sqlServerContext({ nativeBackup: { backupTo: 's3' } }),
      ),
      oracle: await migrationStackOf(makeContext({})),
    };

    for (const migrationStack of Object.values(projects)) {
      // No `policy`: the default keeps the account's administrative access.
      expect(propsOf(migrationStack, 'LandingBucketKey')).toEqual({
        alias: 'alias/test-project-landing',
        description: expect.any(String),
        enableKeyRotation: true,
        removalPolicy: 'RemovalPolicy.DESTROY',
        pendingWindow: { call: 'Duration.days', args: [7] },
      });
      expect(propsOf(migrationStack, 'LandingBucket')).toMatchObject({
        encryption: 's3.BucketEncryption.KMS',
        encryptionKey: 'landingKey',
        bucketKeyEnabled: true,
      });
      // Uploads in parts fail without Decrypt.
      expect(
        callsIn(migrationStack).filter(({ call }) =>
          call.startsWith('landingKey.'),
        ),
      ).toEqual([
        {
          call: 'landingKey.grant',
          args: ['grantee', 'kms:GenerateDataKey', 'kms:Decrypt'],
        },
      ]);
      expect(
        policyStatements(migrationStack)
          .flatMap(({ actions }) => actions)
          .filter((action) => action.startsWith('kms:')),
      ).toEqual([]);
    }

    // The bucket's own grants carry the key's use with them.
    const keyUsers = (migrationStack: string) =>
      callsIn(migrationStack)
        .filter(
          ({ call }) =>
            call === 'grantLandingKeyUse' ||
            call.startsWith('landingBucket.grant'),
        )
        .map(({ call, args }) => `${call}(${String(args[0])})`);
    expect(keyUsers(projects.sqlServerFromDisk)).toEqual([
      'landingBucket.grantRead(rdsS3Role)',
      'grantLandingKeyUse(backupUploadRole)',
    ]);
    expect(keyUsers(projects.sqlServerToS3)).toEqual([
      'landingBucket.grantRead(rdsS3Role)',
      'grantLandingKeyUse(backupWriter)',
    ]);
    expect(keyUsers(projects.oracle)).toEqual([
      'grantLandingKeyUse(this.executorRole)',
      'landingBucket.grantReadWrite(rdsS3Role)',
    ]);
  });

  it("gives SQL Server's executor role only what its steps call, none of Oracle's", async () => {
    const read = await renderProject(sqlServerContext());

    const actions = policyStatements(
      executorRoleSource(await read('src/stacks/migration-stack.ts')),
    ).flatMap(({ actions }) => actions);
    expect(new Set(actions)).toEqual(
      new Set([
        's3:ListBucket',
        's3:ListBucketMultipartUploads',
        'secretsmanager:GetSecretValue',
        'secretsmanager:DescribeSecret',
        'cloudformation:DescribeStacks',
        'sts:GetCallerIdentity',
      ]),
    );
  });

  it("lets the laptop VPN reach only the database's port, on the database's subnets", async () => {
    const read = await renderProject(sqlServerContext());

    const migrationStack = await read('src/stacks/migration-stack.ts');
    expect(propsOf(migrationStack, 'ClientVpn')).toMatchObject({
      authorizeAllUsersToVpcCidr: false,
      securityGroups: ['clientVpnSecurityGroup'],
    });
    expect(initializerOf(migrationStack, 'databaseSubnets')).toEqual({
      call: 'props.vpc.selectSubnets',
      args: [{ subnetType: 'ec2.SubnetType.PRIVATE_ISOLATED' }],
    });
    const calls = callsIn(migrationStack);
    expect(calls.map(({ call }) => call)).toContain(
      'databaseSubnets.subnets.forEach',
    );
    expect(
      calls.filter(({ call }) => call === 'clientVpn.addAuthorizationRule'),
    ).toEqual([
      {
        call: 'clientVpn.addAuthorizationRule',
        args: [expect.anything(), { cidr: 'subnet.ipv4CidrBlock' }],
      },
    ]);
    expect(propsOf(migrationStack, 'ClientVpnSecurityGroup')).toMatchObject({
      allowAllOutbound: false,
    });
    expect(assignmentsTo(migrationStack, 'securityGroupEgress')).toEqual([
      {
        of: 'clientVpnSecurityGroup.node.defaultChild',
        value: [
          expect.objectContaining({
            ipProtocol: 'tcp',
            fromPort: 1433,
            toPort: 1433,
            destinationSecurityGroupId: 'props.securityGroup.securityGroupId',
          }),
        ],
      },
    ]);
  });

  it('lets the laptop VPN reach an EC2 target in the subnets with egress, where it runs', async () => {
    const read = await renderProject(makeContext({ target: 'ec2' }));
    const migrationStack = await read('src/stacks/migration-stack.ts');

    expect(initializerOf(migrationStack, 'databaseSubnets')).toEqual({
      call: 'props.vpc.selectSubnets',
      args: [{ subnetType: 'ec2.SubnetType.PRIVATE_WITH_EGRESS' }],
    });
  });

  it('gives a SQL Server RDS project no NAT gateway and no public subnet', async () => {
    const read = await renderProject(sqlServerContext());

    const vpc = propsOf(await read('src/stacks/network-stack.ts'), 'Vpc');
    expect(vpc.natGateways).toBe(0);
    expect(vpc.subnetConfiguration).toEqual([
      expect.objectContaining({
        subnetType: 'ec2.SubnetType.PRIVATE_ISOLATED',
      }),
    ]);
  });

  it('lists the isolated subnets first, so their ranges stay put whether or not the egress subnets follow', async () => {
    const read = await renderProject(makeContext({}));

    const vpc = propsOf(await read('src/stacks/network-stack.ts'), 'Vpc');
    expect(vpc.subnetConfiguration).toEqual([
      expect.objectContaining({
        subnetType: 'ec2.SubnetType.PRIVATE_ISOLATED',
      }),
      expect.objectContaining({ subnetType: 'ec2.SubnetType.PUBLIC' }),
      expect.objectContaining({
        subnetType: 'ec2.SubnetType.PRIVATE_WITH_EGRESS',
      }),
    ]);
  });

  // Clean up deletes the migration stacks, which CloudFormation refuses while
  // another stack imports from them.
  it('builds the database and network stacks from nothing in the migration stacks', async () => {
    const main = await (await renderProject(makeContext({})))('src/main.ts');

    expect(propsOf(main, 'test-project-network')).toEqual({ env: 'env' });
    expect(propsOf(main, 'test-project-rds')).toEqual({
      env: 'env',
      vpc: 'networkStack.vpc',
      securityGroup: 'networkStack.dbSecurityGroup',
    });
  });

  // The table mappings used to be a single `schema-name: '%'` rule, which
  // hands DMS the whole dictionary — SYS, SYSTEM, RDSADMIN included. That reads
  // as a working task until CDC reaches an object with no primary key.
  it('builds one DMS selection rule per migration schema and no wildcard', async () => {
    const migrationSyncStack = await renderSyncStack({
      migrationSchemas: ['MATSCHEMA', 'MATSCHEMA2'],
    });
    // Prettier renders the object literal with unquoted `rules:`, so this is
    // matched as source text rather than parsed as JSON.
    const mappings = /tableMappings: JSON\.stringify\((\{[\s\S]*?\}\))/.exec(
      migrationSyncStack,
    )?.[1];
    expect(mappings).toBeDefined();

    const schemaNames = [
      ...(mappings as string).matchAll(/'schema-name': '([^']+)'/g),
    ].map((m) => m[1]);
    expect(schemaNames).toEqual(['MATSCHEMA', 'MATSCHEMA2']);
    // A leftover `schema-name: '%'` alongside the per-schema rules would put
    // the whole dictionary back in scope.
    expect(schemaNames).not.toContain('%');

    // Rule ids have to be distinct or DMS rejects the mappings outright.
    const ruleIds = [
      ...(mappings as string).matchAll(/'rule-id': '([^']+)'/g),
    ].map((m) => m[1]);
    expect(ruleIds).toHaveLength(2);
    expect(new Set(ruleIds).size).toBe(2);
    expect([
      ...(mappings as string).matchAll(/'rule-action': 'include'/g),
    ]).toHaveLength(2);
  });

  // With `UseDirectPathFullLoad` left at its default of true, CDC applied
  // no rows at all while the task still reported `running` with TablesErrored 0
  // — direct path cannot load a table with a trigger (ORA-26086) or a GENERATED
  // ALWAYS identity column (ORA-02373 / ORA-32795), and each failure kills that
  // subtask's target stream so the SORTER never resumes reading the source.
  // Asserted here because the symptom names nothing: it took reading
  // SOURCE_CAPTURE against TARGET_APPLY in CloudWatch to find, and a template
  // edit that dropped this setting would look like a working deployment.
  // AF1 falls back to the CloudWatch heuristic when the recovery table is
  // missing, so losing this setting (a merge that keeps only another
  // TargetMetadata block, say) would not fail anything — only this test.
  it('keeps the DMS task recovery table on, which AF1 gates cutover on', async () => {
    const migrationSyncStack = await renderSyncStack({
      needsEfs: false,
    });
    const targetMetadata = /TargetMetadata: \{[^}]*\}/.exec(
      migrationSyncStack,
    )?.[0];
    expect(targetMetadata).toContain('TaskRecoveryTableEnabled: true');
  });

  // The recovery table moves only when DMS applies something to the Target.
  // After quiesce nothing in scope is left to apply, and only the status
  // table's minute-by-minute writes carry the position past the frozen SCN —
  // without them AF1 waits its full hour and fails. The
  // task still starts and replicates without it, so only this test notices.
  it('keeps the DMS status table on, which moves the AF1 gate on a quiet Source', async () => {
    const migrationSyncStack = await renderSyncStack({ needsEfs: false });
    const controlTables = /ControlTablesSettings: \{[^}]*\}/.exec(
      migrationSyncStack,
    )?.[0];
    expect(controlTables).toContain("ControlSchema: 'ADMIN'");
    expect(controlTables).toContain('StatusTableEnabled: true');
  });

  it('disables direct-path full load on the DMS target endpoint', async () => {
    const migrationSyncStack = await renderSyncStack({});
    expect(migrationSyncStack).toContain('useDirectPathFullLoad: false');

    // It has to sit in the TARGET endpoint's oracleSettings — the setting only
    // exists there, and DMS silently ignores it anywhere else.
    const targetEndpoint =
      /new dms\.CfnEndpoint\(this, 'TargetEndpoint', \{[\s\S]*?\n {4}\}\);/.exec(
        migrationSyncStack,
      )?.[0];
    expect(targetEndpoint).toBeDefined();
    expect(targetEndpoint).toContain('useDirectPathFullLoad: false');
  });

  // W-6: the VPC takes the record's CIDR instead of CDK's 10.0.0.0/16 default.
  // MAT reaches the Target over a path built outside the IaC, so the network
  // stack only publishes what that path needs.
  describe('Target VPC CIDR', () => {
    async function render(overrides: Record<string, unknown>) {
      const read = await renderProject(makeContext(overrides));
      return {
        network: await read('src/stacks/network-stack.ts'),
        readme: await read('README.md'),
      };
    }

    it('pins the VPC CIDR and says so in the README', async () => {
      const { network, readme } = await render({ vpcCidr: '10.50.0.0/16' });
      expect(network).toContain("ec2.IpAddresses.cidr('10.50.0.0/16')");
      // The generated README is Prettier-formatted, which pads table cells.
      expect(readme).toMatch(/\| \*\*VPC CIDR\*\* +\| `10\.50\.0\.0\/16` +\|/);
    });

    it('outputs the VPC id and CIDR and documents the path from MAT', async () => {
      const { network, readme } = await render({});
      expect(network).toContain("new CfnOutput(this, 'VpcId'");
      expect(network).toContain("new CfnOutput(this, 'VpcCidr'");
      expect(readme).toContain('## Network path from MAT to the Target');
      expect(readme).toContain('**This IaC does not create that path.**');
    });

    it.each([
      ['MAT on a laptop', {}, false],
      [
        'peered with commands',
        { targetConnection: 'peering', matVpcCidr: '10.0.0.0/16' },
        true,
      ],
      [
        'peered by hand on RDS Custom or EC2',
        { targetConnection: 'peering-by-hand', matVpcCidr: '10.0.0.0/16' },
        true,
      ],
      [
        'MAT in AWS, on a path built by hand',
        { targetConnection: 'none', matVpcCidr: '10.0.0.0/16' },
        false,
      ],
    ])(
      "sends clean-up to MAT's peering steps only for a VPC they peer: %s",
      async (_case, overrides, peersWithMat) => {
        const { readme } = await render(overrides);
        const cleanUp = readme.slice(
          readme.indexOf('## Clean up'),
          readme.indexOf('## Deleting everything'),
        );
        const deletingEverything = readme.slice(
          readme.indexOf('## Deleting everything'),
        );

        expect(cleanUp.includes('removed the peering')).toBe(peersWithMat);
        expect(cleanUp.includes('nothing needs the Client VPN')).toBe(
          !peersWithMat,
        );
        expect(deletingEverything.includes('**Undo the')).toBe(peersWithMat);
      },
    );
  });

  it('always generates the executor role, even when DMS and the Source DB secret are both unneeded', async () => {
    const read = await renderProject(
      makeContext({
        migrationStrategy: 'oracle-data-pump',
        dmsRunBy: undefined,
        needsSourceDbSecret: false,
        needsVpcWorker: false,
        workerEphemeral: false,
      }),
    );
    const migrationStack = await read('src/stacks/migration-stack.ts');
    expect(migrationStack).toContain(
      `roleName: '${scopedRoleName(EXECUTOR_ROLE_PREFIX, 'test-project')}'`,
    );
  });

  /**
   * IAM role names are global to an AWS account, so two migrations deployed
   * into one account must not render the same name — otherwise the second
   * `cdk deploy` fails with EntityAlreadyExists, and re-deploying the same
   * database overwrites the first role's trust policy.
   */
  it('renders a different executor role name for each project', async () => {
    const rendered: string[] = [];
    for (const projectName of ['orclee', 'freepdb1']) {
      const projectDir = join(tmpDir, projectName);
      await generateCdkProject(
        projectDir,
        makeContext({ projectName }) as never,
      );
      rendered.push(
        await fs.readFile(
          join(projectDir, 'src/stacks/migration-stack.ts'),
          'utf-8',
        ),
      );
    }
    const roleNames = rendered.map(
      (content) =>
        /roleName: '(mat-migration-executor-[^']*)'/.exec(content)?.[1],
    );
    expect(roleNames[0]).toBeDefined();
    expect(roleNames[1]).toBeDefined();
    expect(roleNames[0]).not.toBe(roleNames[1]);
  });

  /** The Source endpoint block of the generated migration-sync stack. */
  async function sourceEndpointOf(
    overrides: Record<string, unknown>,
  ): Promise<string> {
    const migrationSyncStack = await renderSyncStack(overrides);
    const block =
      /new dms\.CfnEndpoint\(this, 'SourceEndpoint', \{[\s\S]*?\n {4}\}\);/.exec(
        migrationSyncStack,
      )?.[0];
    expect(block).toBeDefined();
    return block ?? '';
  }

  // dbIdentifier may be renamed in Review Inventory; the renamed value names
  // no service on the Source.
  it('points the DMS Source endpoint at sourceServiceName, not dbIdentifier', async () => {
    const block = await sourceEndpointOf({
      dbIdentifier: 'renamed',
      sourceServiceName: 'ORCLPDB1',
    });
    expect(block).toContain("databaseName: 'ORCLPDB1'");
    expect(block).not.toContain("databaseName: 'renamed'");
  });

  // LogMiner is not supported for a PDB.
  it('uses Binary Reader for a CDB Source and LogMiner otherwise', async () => {
    const cdb = await sourceEndpointOf({ sourceIsCdb: true });
    expect(cdb).toContain(
      "extraConnectionAttributes: 'useLogMinerReader=N;useBfile=Y'",
    );
    expect(cdb).not.toContain("'useLogMinerReader=Y;useBfile=N'");

    const nonCdb = await sourceEndpointOf({ sourceIsCdb: false });
    expect(nonCdb).toContain(
      "extraConnectionAttributes: 'useLogMinerReader=Y;useBfile=N'",
    );
    expect(nonCdb).not.toContain("'useLogMinerReader=N;useBfile=Y'");
  });

  // Left unset, DMS runs limited LOB mode at 32 KB and cuts a longer LOB
  // changed during CDC to 32768 bytes without failing the task (measured).
  it('runs the DMS task in full LOB mode so no LOB is truncated', async () => {
    const migrationSyncStack = await renderSyncStack({});
    expect(migrationSyncStack).toContain(
      [
        '        TargetMetadata: {',
        '          TaskRecoveryTableEnabled: true,',
        '          SupportLobs: true,',
        '          FullLobMode: true,',
        '          LobChunkSize: 64,',
        '          LimitedSizeLobMode: false,',
        '        },',
      ].join('\n'),
    );
    expect(migrationSyncStack).not.toContain('LobMaxSize:');
  });
});

/**
 * The generated role name and the ARN `executor-credentials.ts` assumes at
 * runtime are produced by this one function. If it ever grows a second
 * implementation, or stops being deterministic, the two sides diverge and every
 * execution Async Task fails with an AccessDenied that names no cause — the exact
 * failure this naming was introduced to fix.
 */
describe('dmsTaskResourceIdentifier', () => {
  const DMS_RULE = /^[A-Za-z](?!.*--)[A-Za-z0-9-]{0,29}[A-Za-z0-9]$/;

  it('keeps a name that fits as it was, so a deployed task is not replaced', () => {
    expect(dmsTaskResourceIdentifier('orclee')).toBe('orclee-cdc-only');
    // 22 + 9 = 31, the most that fits.
    expect(dmsTaskResourceIdentifier('a'.repeat(22))).toBe(
      `${'a'.repeat(22)}-cdc-only`,
    );
  });

  it('cuts a longer one to 31 characters DMS accepts', () => {
    for (const projectName of [
      'a'.repeat(23),
      'prodcdb-sales-report-pdb',
      // A hyphen right where the head is cut must not end it.
      'abcdefghijkl-mnopqrstuvwxyz',
      sanitizeProjectName('X'.repeat(117)),
    ]) {
      const id = dmsTaskResourceIdentifier(projectName);
      expect(id.length).toBeLessThanOrEqual(31);
      expect(id).toMatch(DMS_RULE);
      expect(id.endsWith('-cdc-only')).toBe(true);
    }
  });

  it('keeps two long names that share a head apart, and gives one name the same id each time', () => {
    const head = 'prodcdb-sales-report';
    const a = dmsTaskResourceIdentifier(`${head}-pdb1`);
    const b = dmsTaskResourceIdentifier(`${head}-pdb2`);
    expect(a).not.toBe(b);
    expect(dmsTaskResourceIdentifier(`${head}-pdb1`)).toBe(a);
  });
});

describe('scopedRoleName', () => {
  const IAM_ROLE_NAME_MAX_LENGTH = 64;

  it('appends the project name when it fits', () => {
    expect(scopedRoleName(EXECUTOR_ROLE_PREFIX, 'orclee')).toBe(
      'mat-migration-executor-orclee',
    );
  });

  it('is deterministic across calls', () => {
    const projectName =
      'orclcdb-extremely-long-source-database-identifier-here';
    expect(scopedRoleName(EXECUTOR_ROLE_PREFIX, projectName)).toBe(
      scopedRoleName(EXECUTOR_ROLE_PREFIX, projectName),
    );
  });

  it('stays within the IAM 64-character limit', () => {
    const projectName = sanitizeProjectName('X'.repeat(200));
    expect(
      scopedRoleName(EXECUTOR_ROLE_PREFIX, projectName).length,
    ).toBeLessThanOrEqual(IAM_ROLE_NAME_MAX_LENGTH);
  });

  it('keeps two long project names distinct instead of truncating them together', () => {
    // Identical for the first 60 characters — a plain truncation would collapse
    // these onto one name and silently reintroduce the collision.
    const head = 'orclcdb-production-primary-database-identifier-long-enough';
    const a = scopedRoleName(EXECUTOR_ROLE_PREFIX, `${head}-a`);
    const b = scopedRoleName(EXECUTOR_ROLE_PREFIX, `${head}-b`);
    expect(a.length).toBeLessThanOrEqual(IAM_ROLE_NAME_MAX_LENGTH);
    expect(b.length).toBeLessThanOrEqual(IAM_ROLE_NAME_MAX_LENGTH);
    expect(a).not.toBe(b);
  });

  it('refuses an empty project name rather than naming every project alike', () => {
    // sanitizeProjectName returns '' for a dbIdentifier with no [a-z0-9-]
    // characters; left unchecked, every such migration would share one
    // account-global role name.
    expect(sanitizeProjectName('///')).toBe('');
    expect(() => scopedRoleName(EXECUTOR_ROLE_PREFIX, '')).toThrow(
      /empty projectName/,
    );
  });
});
