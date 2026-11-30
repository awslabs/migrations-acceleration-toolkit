/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';

const { mockRdsSend } = vi.hoisted(() => ({ mockRdsSend: vi.fn() }));
vi.mock('@aws-sdk/client-rds', () => ({
  RDSClient: vi.fn().mockImplementation(function () {
    return { send: mockRdsSend };
  }),
  DescribeDBInstancesCommand: vi.fn().mockImplementation(function (input) {
    return { __type: 'DescribeDBInstances', input };
  }),
}));

const { mockRunSqlInline } = vi.hoisted(() => ({ mockRunSqlInline: vi.fn() }));
vi.mock('../oracle-collector/sqlplus-executor.js', () => ({
  runSqlInline: mockRunSqlInline,
}));

import {
  assertTargetCredentialsUsable,
  dbInstanceIdentifierFromEndpoint,
  describeTargetAuthFailure,
  isTargetAuthFailure,
} from './target-auth-failure.js';

const CREDENTIALS = (async () => ({
  accessKeyId: 'a',
  secretAccessKey: 'b',
})) as never;

const ENDPOINT = 'my-project-db.abc123xyz.ap-southeast-2.rds.amazonaws.com';

const PARAMS = {
  connectString: 'admin/pw@host:1521/ORCL',
  projectName: 'my-project',
  endpointAddress: ENDPOINT,
  credentials: CREDENTIALS,
  region: 'ap-southeast-2',
};

function ok() {
  return { stdout: '1', stderr: '', exitCode: 0, errors: [] };
}

function authFailed() {
  return {
    stdout: '',
    stderr: '',
    exitCode: 1,
    errors: [
      { code: 'ORA-01017', message: 'invalid username/password; logon denied' },
    ],
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mockRdsSend.mockResolvedValue({ DBInstances: [{}] });
});

describe('isTargetAuthFailure', () => {
  it('recognises the credential errors Oracle reports for a bad password', () => {
    expect(isTargetAuthFailure([{ code: 'ORA-01017' }])).toBe(true);
    expect(isTargetAuthFailure([{ code: 'ORA-28000' }])).toBe(true);
  });

  // ORA-12514 is a wrong service name, not a wrong password — claiming the
  // secret had drifted would send the operator to the wrong place entirely.
  it('does not claim unrelated Oracle errors', () => {
    expect(isTargetAuthFailure([{ code: 'ORA-12514' }])).toBe(false);
    expect(isTargetAuthFailure([])).toBe(false);
  });
});

describe('dbInstanceIdentifierFromEndpoint', () => {
  // The stack sets no instanceIdentifier, so the physical id is
  // CloudFormation-generated and the endpoint is the only place MAT can read it.
  it('takes the instance id from the endpoint hostname', () => {
    expect(dbInstanceIdentifierFromEndpoint(ENDPOINT)).toBe('my-project-db');
  });

  it('returns nothing when there is no endpoint to read', () => {
    expect(dbInstanceIdentifierFromEndpoint(undefined)).toBeUndefined();
    expect(dbInstanceIdentifierFromEndpoint('')).toBeUndefined();
  });
});

describe('describeTargetAuthFailure', () => {
  it('names the two sides and the order to write them in', async () => {
    const message = await describeTargetAuthFailure({
      projectName: 'my-project',
      endpointAddress: ENDPOINT,
      credentials: CREDENTIALS,
      region: 'ap-southeast-2',
    });

    expect(message).toContain('my-project-target-db-credentials');
    expect(message).toContain('NOT RDS-managed');
    expect(message).toContain('put-secret-value');
    expect(message).toContain('modify-db-instance');
    expect(message).toContain('my-project-db');
    // Redeploying is the operator's first instinct and does not work here.
    expect(message).toContain("Re-running 'cdk deploy' will not do this");
  });

  // If someone has since run --manage-master-user-password, MAT is reading a
  // secret that governs nothing, and pointing MAT at RDS's secret is not an
  // option: the name is load-bearing in three places.
  it('reports a handover to an RDS-managed secret as the different problem it is', async () => {
    mockRdsSend.mockResolvedValue({
      DBInstances: [
        {
          MasterUserSecret: {
            SecretArn:
              'arn:aws:secretsmanager:ap-southeast-2:1234:secret:rds!db-033d7456-xmJRDx',
          },
        },
      ],
    });

    const message = await describeTargetAuthFailure({
      projectName: 'my-project',
      endpointAddress: ENDPOINT,
      credentials: CREDENTIALS,
      region: 'ap-southeast-2',
    });

    expect(message).toContain('rds!db-033d7456-xmJRDx');
    expect(message).toContain('stale copy');
    // The DMS charset trap that makes the managed secret an incomplete answer.
    expect(message).toContain('DMS forbids');
  });

  it('still explains the split when the instance cannot be described', async () => {
    mockRdsSend.mockRejectedValue(new Error('AccessDenied'));

    const message = await describeTargetAuthFailure({
      projectName: 'my-project',
      endpointAddress: ENDPOINT,
      credentials: CREDENTIALS,
      region: 'ap-southeast-2',
    });

    expect(message).toContain('my-project-target-db-credentials');
    expect(message).not.toContain('AccessDenied');
  });
});

describe('assertTargetCredentialsUsable', () => {
  it('passes a working credential through silently', async () => {
    mockRunSqlInline.mockResolvedValue(ok());

    await expect(
      assertTargetCredentialsUsable(PARAMS),
    ).resolves.toBeUndefined();
    expect(mockRunSqlInline).toHaveBeenCalledTimes(1);
    // No point describing a failure that did not happen.
    expect(mockRdsSend).not.toHaveBeenCalled();
  });

  it('turns ORA-01017 into the secret/instance split it actually is', async () => {
    mockRunSqlInline.mockResolvedValue(authFailed());

    await expect(assertTargetCredentialsUsable(PARAMS)).rejects.toThrow(
      /ORA-01017[\s\S]*my-project-target-db-credentials/,
    );
  });

  // The probe is not a connectivity check. A wrong service name must reach the
  // caller as itself, from the step that actually needed the connection.
  it('leaves a non-authentication error to the caller', async () => {
    mockRunSqlInline.mockResolvedValue({
      stdout: '',
      stderr: '',
      exitCode: 1,
      errors: [
        { code: 'ORA-12514', message: 'listener does not know of service' },
      ],
    });

    await expect(
      assertTargetCredentialsUsable(PARAMS),
    ).resolves.toBeUndefined();
  });
});
