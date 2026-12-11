/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { promises as fs } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';
import { randomUUID } from 'crypto';
import { t } from '../init.js';
import type { IInventoryRecord } from '../schema/inventory.js';
import {
  getInventoryDir,
  getMigrationSettingsDir,
  saveExecutionSettings,
} from './inventory-io.js';
import { MigrationExecutionSettingsSchema } from '../schema/execution-settings.js';
import { generateIac } from './generate-iac.js';

const caller = t.createCallerFactory(t.router({ generateIac }))({});

/**
 * An identifier saved before the inventory checked it on entry stays as it was
 * through every edit that leaves it alone, so IaC generation is where it is
 * refused — before Deploy creates the wave's stacks, rather than at A1.
 */
describe('generateIac — Database Identifier', () => {
  let tmpDir: string;
  let originalDataDir: string | undefined;
  const fetchMock = vi.fn(async () => new Response(null, { status: 200 }));

  beforeEach(async () => {
    tmpDir = join(tmpdir(), 'mat-db-test-' + randomUUID());
    await fs.mkdir(tmpDir, { recursive: true });
    originalDataDir = process.env.DATA_DIR;
    process.env.DATA_DIR = tmpDir;
    fetchMock.mockClear();
    vi.stubGlobal('fetch', fetchMock);
  });

  afterEach(async () => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    if (originalDataDir !== undefined) {
      process.env.DATA_DIR = originalDataDir;
    } else {
      delete process.env.DATA_DIR;
    }
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  async function writeInventory(
    migrationId: string,
    records: Partial<IInventoryRecord>[],
  ): Promise<void> {
    const dir = getInventoryDir(migrationId);
    await fs.mkdir(dir, { recursive: true });
    const revisionId = randomUUID();
    await fs.writeFile(
      join(dir, `${revisionId}.json`),
      JSON.stringify({
        migrationId,
        revisionId,
        uploadedAt: '2026-10-01T00:00:00.000Z',
        records: records.map((r) => ({
          assessmentStatus: 'success',
          included: true,
          targetAWSRegion: 'us-east-1',
          ...r,
        })),
      }),
      'utf-8',
    );
  }

  it('refuses a Hybrid Oracle identifier the dump file cannot carry, names only that one, and writes nothing', async () => {
    const migrationId = randomUUID();
    await writeInventory(migrationId, [
      { dbIdentifier: 'ORCLCDB/PDB1', sourceEngine: 'oracle' },
      { dbIdentifier: 'DBACDB/PDB2', sourceEngine: 'oracle' },
      { dbIdentifier: 'SQLHOST/INST1', sourceEngine: 'sqlserver' },
    ]);
    // Hybrid data migration = No: the manual branch names no dump file.
    await saveExecutionSettings(
      migrationId,
      MigrationExecutionSettingsSchema.parse({
        migrationId,
        databases: { 'DBACDB/PDB2': { executionMode: 'dba' } },
      }),
    );
    const token = randomUUID();

    await caller.generateIac({
      input: { entityIds: ['ORCLCDB/PDB1', 'DBACDB/PDB2', 'SQLHOST/INST1'] },
      token,
      callback: 'http://localhost:9999/callback',
      migrationId,
    });

    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalled());
    const [, init] = fetchMock.mock.calls[0] as unknown as [
      string,
      { body: string },
    ];
    const body = JSON.parse(init.body);
    expect(body.status).toBe('failure');
    expect(body.error.message).toMatch(
      /^Database Identifier 'ORCLCDB\/PDB1' cannot name the DataPump dump file/,
    );
    expect(body.error.message).not.toContain('DBACDB');
    expect(body.error.message).not.toContain('SQLHOST');
    // Nothing rewrites the identifier at this point, so the entry-time
    // "a slash is turned into an underscore" must not be said.
    expect(body.error.message).not.toMatch(/slash is turned into/i);
    await expect(
      fs.access(join(getMigrationSettingsDir(migrationId), 'iac')),
    ).rejects.toThrow();
  });

  it('leaves out a server that is only assessed when given no entity ids', async () => {
    vi.stubEnv('MAT_AWS_ACCOUNT_ID', '111122223333');
    const migrationId = randomUUID();
    const dmsServer = {
      sourceEngine: 'sqlserver',
      recMigrationStrategy: 'native-backup-restore-dms',
    } as const;
    await writeInventory(migrationId, [
      { ...dmsServer, dbIdentifier: 'SQL1', migrationDatabases: ['Sales'] },
      { ...dmsServer, dbIdentifier: 'SQL2', migrationDatabases: [] },
    ]);
    await saveExecutionSettings(
      migrationId,
      MigrationExecutionSettingsSchema.parse({
        migrationId,
        targetVpcCidr: '10.20.0.0/16',
      }),
    );

    await caller.generateIac({
      input: {},
      token: randomUUID(),
      callback: 'http://localhost:9999/callback',
      migrationId,
    });

    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalled());
    const [, init] = fetchMock.mock.calls[0] as unknown as [
      string,
      { body: string },
    ];
    const body = JSON.parse(init.body);
    expect(body.status).toBe('success');
    expect(await fs.readdir(body.output.outputPath)).toEqual(['sql1']);
  });

  // CloudFormation refuses a stack name that does not start with a letter, so
  // `1orcl-rds` would fail only at Deploy. Every database gets the stacks.
  it('refuses an identifier whose stacks cannot be named, whatever its engine or mode, and writes nothing', async () => {
    const migrationId = randomUUID();
    await writeInventory(migrationId, [
      { dbIdentifier: '1ORCL', sourceEngine: 'oracle' },
      { dbIdentifier: '2019SQL', sourceEngine: 'sqlserver' },
      { dbIdentifier: 'ORCLEE', sourceEngine: 'oracle' },
    ]);
    await saveExecutionSettings(
      migrationId,
      MigrationExecutionSettingsSchema.parse({
        migrationId,
        databases: { '1ORCL': { executionMode: 'dba' } },
      }),
    );
    const token = randomUUID();

    await caller.generateIac({
      input: { entityIds: ['1ORCL', '2019SQL', 'ORCLEE'] },
      token,
      callback: 'http://localhost:9999/callback',
      migrationId,
    });

    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalled());
    const [, init] = fetchMock.mock.calls[0] as unknown as [
      string,
      { body: string },
    ];
    const body = JSON.parse(init.body);
    expect(body.status).toBe('failure');
    expect(body.error.message).toMatch(
      /^Database Identifier '1ORCL' gives the project name '1orcl', which does not start with a letter/,
    );
    expect(body.error.message).toContain("Database Identifier '2019SQL'");
    expect(body.error.message).not.toContain("'ORCLEE'");
    await expect(
      fs.access(join(getMigrationSettingsDir(migrationId), 'iac')),
    ).rejects.toThrow();
  });
});
