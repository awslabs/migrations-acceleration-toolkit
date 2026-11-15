/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { STSClient } from '@aws-sdk/client-sts';

/**
 * The region for calls MAT makes as itself, such as to STS: its own region,
 * never a target's, as an opt-in region MAT's account has not enabled refuses
 * its credentials. us-east-1, which every account has, when MAT has none set.
 */
export async function matRegion(): Promise<string> {
  const client = new STSClient({});
  try {
    return await client.config.region();
  } catch {
    return 'us-east-1';
  } finally {
    client.destroy();
  }
}
