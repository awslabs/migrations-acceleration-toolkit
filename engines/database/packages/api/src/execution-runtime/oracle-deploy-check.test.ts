/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import type { IInventoryRecord } from '../schema/inventory.js';

const mocks = vi.hoisted(() => ({
  settings: vi.fn(),
  credentials: vi.fn(),
  outputs: vi.fn(),
  sourceSecret: vi.fn(),
  externalId: vi.fn(),
  loadOrCreateExternalId: vi.fn(),
  assumeRole: vi.fn(),
}));
vi.mock('../procedures/inventory-io.js', () => ({
  loadExecutionSettings: mocks.settings,
  loadExternalId: mocks.externalId,
  loadOrCreateExternalId: mocks.loadOrCreateExternalId,
}));
vi.mock('./executor-credentials.js', () => ({
  assumeExecutorRole: mocks.assumeRole,
}));
vi.mock('./cfn-outputs.js', () => ({ readCfnStackOutputs: mocks.outputs }));
vi.mock('./source-db-secret.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./source-db-secret.js')>()),
  getOracleSourceDbSecret: mocks.sourceSecret,
}));

import { checkOracleDeployment } from './oracle-deploy-check.js';

const record = {
  dbIdentifier: 'ORCLCDB_PDB1',
  targetAWSRegion: 'ap-southeast-2',
} as IInventoryRecord;

const hybrid = {
  migrationId: 'm',
  executionMode: 'hybrid',
  targetAwsAccountId: '111111111111',
};

beforeEach(() => {
  vi.clearAllMocks();
  mocks.settings.mockResolvedValue(hybrid);
  mocks.externalId.mockResolvedValue('external-id');
  mocks.assumeRole.mockReturnValue(mocks.credentials);
  mocks.credentials.mockResolvedValue({ accessKeyId: 'x' });
  mocks.outputs.mockResolvedValue({
    EndpointAddress: 'db.example',
    EndpointPort: '1521',
    DatabaseName: 'PDB1',
  });
  mocks.sourceSecret.mockResolvedValue({});
});

describe('checkOracleDeployment', () => {
  it('is ready when the role, the stack and a filled-in Source secret are all there', async () => {
    const row = await checkOracleDeployment('m', record);

    expect(row).toMatchObject({
      result: 'ready',
      stackName: 'orclcdb-pdb1-rds',
      targetAwsAccountId: '111111111111',
      endpoint: { host: 'db.example', port: '1521', serviceName: 'PDB1' },
      sourceSecret: {
        name: 'orclcdb-pdb1-source-db-credentials',
        state: 'populated',
      },
    });
    expect(mocks.outputs).toHaveBeenCalledWith(
      'orclcdb-pdb1-rds',
      mocks.credentials,
      'ap-southeast-2',
    );
    expect(mocks.assumeRole).toHaveBeenCalledWith(
      '111111111111',
      'orclcdb-pdb1',
      'external-id',
    );
  });

  it('reads the ExternalId without creating one', async () => {
    await checkOracleDeployment('m', record);

    expect(mocks.externalId).toHaveBeenCalledWith('m', 'orclcdb-pdb1');
    expect(mocks.loadOrCreateExternalId).not.toHaveBeenCalled();
  });

  it('reports a missing ExternalId under assume-role without assuming the role', async () => {
    mocks.externalId.mockResolvedValue(null);

    const row = await checkOracleDeployment('m', record);

    expect(row).toMatchObject({ result: 'problem', failedStep: 'assume-role' });
    expect(row.message).toMatch(/no ExternalId for orclcdb-pdb1/);
    expect(row.message).toMatch(/Generate the IaC again/);
    expect(mocks.assumeRole).not.toHaveBeenCalled();
    expect(mocks.credentials).not.toHaveBeenCalled();
  });

  it('turns an ExternalId that cannot be read into the row, not a throw', async () => {
    mocks.externalId.mockRejectedValue(
      new Error('ExternalId file /x.json is not valid JSON: Unexpected end'),
    );

    const row = await checkOracleDeployment('m', record);

    expect(row).toMatchObject({
      result: 'problem',
      failedStep: 'assume-role',
      message: 'ExternalId file /x.json is not valid JSON: Unexpected end',
    });
    expect(mocks.assumeRole).not.toHaveBeenCalled();
  });

  it('turns settings that cannot be read into an account problem, not a throw', async () => {
    mocks.settings.mockRejectedValue(
      new Error('Execution settings file /s.json is not valid JSON: x'),
    );

    const row = await checkOracleDeployment('m', record);

    expect(row).toMatchObject({
      dbIdentifier: 'ORCLCDB_PDB1',
      result: 'problem',
      failedStep: 'account',
      stackName: 'orclcdb-pdb1-rds',
      region: 'ap-southeast-2',
    });
    expect(row.message).toContain(
      'Execution settings file /s.json is not valid JSON',
    );
    expect(row.targetAwsAccountId).toBeUndefined();
    expect(mocks.externalId).not.toHaveBeenCalled();
  });

  it('does not reach into the Target account in DBA mode', async () => {
    mocks.settings.mockResolvedValue({ ...hybrid, executionMode: 'dba' });

    const row = await checkOracleDeployment('m', record);

    expect(row.result).toBe('not-checked');
    expect(mocks.credentials).not.toHaveBeenCalled();
  });

  it('stops at the first read that fails, and says which', async () => {
    mocks.settings.mockResolvedValue({
      ...hybrid,
      targetAwsAccountId: undefined,
    });
    expect(await checkOracleDeployment('m', record)).toMatchObject({
      result: 'problem',
      failedStep: 'account',
    });

    mocks.settings.mockResolvedValue(hybrid);
    mocks.credentials.mockRejectedValueOnce(
      new Error('not authorized to perform: sts:AssumeRole'),
    );
    expect(await checkOracleDeployment('m', record)).toMatchObject({
      failedStep: 'assume-role',
      message: 'not authorized to perform: sts:AssumeRole',
    });
    expect(mocks.outputs).not.toHaveBeenCalled();

    mocks.outputs.mockRejectedValueOnce(
      new Error('Stack with id orclcdb-pdb1-rds does not exist'),
    );
    expect((await checkOracleDeployment('m', record)).failedStep).toBe('stack');

    mocks.outputs.mockResolvedValueOnce({});
    expect((await checkOracleDeployment('m', record)).failedStep).toBe(
      'outputs',
    );
  });

  it('reports the Source secret by state, keeping the endpoint, and never echoes what it could not parse', async () => {
    mocks.sourceSecret.mockRejectedValueOnce(
      new Error('still holds template placeholders for: host, port'),
    );
    expect(await checkOracleDeployment('m', record)).toMatchObject({
      result: 'problem',
      failedStep: 'source-secret',
      endpoint: { host: 'db.example' },
      sourceSecret: { state: 'placeholders' },
    });

    mocks.sourceSecret.mockRejectedValueOnce(
      Object.assign(new Error('not found'), {
        name: 'ResourceNotFoundException',
      }),
    );
    expect((await checkOracleDeployment('m', record)).sourceSecret?.state).toBe(
      'missing',
    );

    mocks.sourceSecret.mockRejectedValueOnce(
      Object.assign(new Error('expected string, received "hunter2"'), {
        name: 'ZodError',
      }),
    );
    const unreadable = await checkOracleDeployment('m', record);
    expect(unreadable.sourceSecret?.state).toBe('unreadable');
    expect(unreadable.message).not.toContain('hunter2');
  });
});
