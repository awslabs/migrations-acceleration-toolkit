/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import {
  CloudFormationClient,
  DescribeStacksCommand,
} from '@aws-sdk/client-cloudformation';
import type { AwsCredentialIdentityProvider } from '@smithy/types';
import { awsClientConfig } from './aws-client-config.js';

/**
 * Reads a CDK-deployed stack's Outputs by name (§6.7.3). Deploy-time-only
 * physical resource ids — the EFS FileSystemId, the RDS endpoint
 * host/port — have no naming convention MAT can derive ahead of time, so
 * execution Async Tasks resolve them here instead. Generic by design: Stage 7+
 * reuses this for other stack Outputs (e.g. a DMS replication task ARN)
 * without adding a new helper.
 */
export async function readCfnStackOutputs(
  stackName: string,
  credentials: AwsCredentialIdentityProvider,
  region: string,
): Promise<Record<string, string>> {
  const client = new CloudFormationClient(awsClientConfig(region, credentials));

  const response = await client.send(
    new DescribeStacksCommand({ StackName: stackName }),
  );

  const stack = response.Stacks?.[0];
  if (!stack) {
    throw new Error(`CloudFormation stack not found: ${stackName}`);
  }

  const outputs: Record<string, string> = {};
  for (const output of stack.Outputs ?? []) {
    if (output.OutputKey && output.OutputValue !== undefined) {
      outputs[output.OutputKey] = output.OutputValue;
    }
  }
  return outputs;
}
