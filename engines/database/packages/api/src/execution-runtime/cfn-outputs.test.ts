/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';

const mockSend = vi.fn();

vi.mock('@aws-sdk/client-cloudformation', () => ({
  CloudFormationClient: vi.fn().mockImplementation(function () {
    return { send: mockSend };
  }),
  DescribeStacksCommand: vi.fn().mockImplementation(function (input) {
    return { __type: 'DescribeStacks', input };
  }),
}));

import { readCfnStackOutputs } from './cfn-outputs.js';

const CREDENTIALS = (async () => ({
  accessKeyId: 'a',
  secretAccessKey: 'b',
})) as never;

beforeEach(() => {
  vi.clearAllMocks();
});

describe('readCfnStackOutputs', () => {
  it('flattens Outputs into a key/value record', async () => {
    mockSend.mockResolvedValue({
      Stacks: [
        {
          Outputs: [
            { OutputKey: 'FileSystemId', OutputValue: 'fs-0123456789' },
            { OutputKey: 'EndpointAddress', OutputValue: 'db.example.com' },
          ],
        },
      ],
    });

    const outputs = await readCfnStackOutputs(
      'my-project-efs',
      CREDENTIALS,
      'us-east-1',
    );

    expect(outputs).toEqual({
      FileSystemId: 'fs-0123456789',
      EndpointAddress: 'db.example.com',
    });
  });

  it('returns an empty object when the stack has no Outputs', async () => {
    mockSend.mockResolvedValue({ Stacks: [{}] });

    const outputs = await readCfnStackOutputs(
      'my-project-efs',
      CREDENTIALS,
      'us-east-1',
    );

    expect(outputs).toEqual({});
  });

  it('throws when the stack does not exist', async () => {
    mockSend.mockResolvedValue({ Stacks: [] });

    await expect(
      readCfnStackOutputs('missing-stack', CREDENTIALS, 'us-east-1'),
    ).rejects.toThrow(/missing-stack/);
  });
});
