/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import {
  SecretsManagerClient,
  GetSecretValueCommand,
} from '@aws-sdk/client-secrets-manager';
import type { AwsCredentialIdentityProvider } from '@smithy/types';
import type { z } from 'zod';
import { awsClientConfig } from './aws-client-config.js';

/** A secret's JSON value as `schema` reads it. `described` names the secret
 * when it has no string value. */
export async function readJsonSecret<TSchema extends z.ZodType>(
  secretId: string,
  schema: TSchema,
  credentials: AwsCredentialIdentityProvider,
  region: string,
  described: string,
): Promise<z.output<TSchema>> {
  const client = new SecretsManagerClient(awsClientConfig(region, credentials));

  const response = await client.send(
    new GetSecretValueCommand({ SecretId: secretId }),
  );

  if (!response.SecretString) {
    throw new Error(`${described} has no string value`);
  }

  return parseJsonSecret(response.SecretString, schema, described);
}

/**
 * Its errors name only what is wrong, never the value: JSON.parse quotes the
 * text it could not read, and zod can quote what it received.
 */
export function parseJsonSecret<TSchema extends z.ZodType>(
  secretString: string,
  schema: TSchema,
  described: string,
): z.output<TSchema> {
  let value: unknown;
  try {
    value = JSON.parse(secretString);
  } catch {
    throw new Error(`${described} is not JSON.`);
  }
  const parsed = schema.safeParse(value);
  if (!parsed.success) {
    const fields = [
      ...new Set(
        parsed.error.issues.map((issue) => issue.path.join('.') || 'its value'),
      ),
    ];
    throw new Error(
      `${described} has a missing or invalid ${fields.join(', ')}.`,
    );
  }
  return parsed.data;
}
