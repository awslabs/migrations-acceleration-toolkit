/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { GetCallerIdentityCommand, STSClient } from '@aws-sdk/client-sts';
import { AWS_ACCOUNT_ID_RE } from '../schema/execution-settings.js';
import { errorMessage } from '../utils/errors.js';
import { matRegion } from './mat-region.js';

/** The account of MAT's own credentials: the executor role trusts it, and the target VPCs peer with its VPC. */
export async function resolveMatAwsAccountId(): Promise<string> {
  const configured = process.env.MAT_AWS_ACCOUNT_ID;
  if (configured) {
    if (!AWS_ACCOUNT_ID_RE.test(configured)) {
      throw new Error(
        `MAT_AWS_ACCOUNT_ID is "${configured}", not a 12-digit AWS account ID. Set it to the account MAT runs in, or unset it for MAT to look the account up.`,
      );
    }
    return configured;
  }
  const sts = new STSClient({ region: await matRegion() });
  try {
    const { Account } = await sts.send(new GetCallerIdentityCommand({}));
    if (Account) return Account;
    throw new Error('STS returned no account');
  } catch (error) {
    throw new Error(
      `MAT could not tell which AWS account it runs in: ${errorMessage(error)}. Check MAT's AWS credentials, or set MAT_AWS_ACCOUNT_ID.`,
    );
  } finally {
    sts.destroy();
  }
}
