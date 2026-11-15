/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { IS_AWS_DEPLOYMENT, matDataPath } from ':mat/common';

import { TRPCError } from '@trpc/server';
import fs from 'fs';
import path from 'path';
import { publicProcedure } from '../init.js';
import { z } from 'zod';

const KIRO_CREDENTIALS_SECRET_ARN =
  process.env.KIRO_CREDENTIALS_SECRET_ARN || '';

const trim = (val: unknown) => (typeof val === 'string' ? val.trim() : val);

/**
 * Store a Kiro API key.
 * On AWS deployments, stores the key as SecretString in Secrets Manager.
 * On non-AWS deployments, writes the key to a local file.
 */
export const updateKiroApiKey = publicProcedure
  .input(
    z.object({
      apiKey: z.preprocess(trim, z.string().min(1, 'API key cannot be empty')),
    }),
  )
  .output(z.object({ message: z.string() }))
  .mutation(async ({ input }) => {
    if (IS_AWS_DEPLOYMENT) {
      if (!KIRO_CREDENTIALS_SECRET_ARN) {
        throw new TRPCError({
          code: 'INTERNAL_SERVER_ERROR',
          message: 'KIRO_CREDENTIALS_SECRET_ARN is not configured.',
        });
      }

      try {
        const { SecretsManagerClient, PutSecretValueCommand } =
          await import('@aws-sdk/client-secrets-manager');
        const client = new SecretsManagerClient({});
        await client.send(
          new PutSecretValueCommand({
            SecretId: KIRO_CREDENTIALS_SECRET_ARN,
            SecretString: input.apiKey,
          }),
        );
        // Update in-process env so child containers get the new key immediately
        process.env.KIRO_API_KEY = input.apiKey;
        return { message: 'Successfully updated Kiro API key.' };
      } catch (error) {
        console.error('Failed to store Kiro API key:', error);
        throw new TRPCError({
          code: 'INTERNAL_SERVER_ERROR',
          message: 'Unable to store Kiro API key.',
        });
      }
    }

    // Non-AWS path: write to local file
    try {
      const filePath = matDataPath('kiro-api-key');
      fs.mkdirSync(path.dirname(filePath), { recursive: true });
      fs.writeFileSync(filePath, input.apiKey, 'utf-8');
      // Update in-process env so child containers get the new key immediately
      process.env.KIRO_API_KEY = input.apiKey;
      return { message: 'Successfully updated Kiro API key.' };
    } catch (error) {
      console.error('Failed to write Kiro API key to local file:', error);
      throw new TRPCError({
        code: 'INTERNAL_SERVER_ERROR',
        message: 'Unable to store Kiro API key.',
      });
    }
  });

/**
 * Check whether a Kiro API key is configured.
 * On AWS deployments, checks Secrets Manager for a SecretString.
 * On non-AWS deployments, checks if the local file exists and is non-empty.
 */
export const getKiroApiKeyStatus = publicProcedure
  .input(z.object({}))
  .output(z.object({ configured: z.boolean() }))
  .query(async () => {
    console.log('[getKiroApiKeyStatus] called');

    if (IS_AWS_DEPLOYMENT) {
      if (!KIRO_CREDENTIALS_SECRET_ARN) {
        console.log('[getKiroApiKeyStatus] no secret ARN configured');
        return { configured: false };
      }

      try {
        const { SecretsManagerClient, GetSecretValueCommand } =
          await import('@aws-sdk/client-secrets-manager');
        const client = new SecretsManagerClient({});
        const secret = await client.send(
          new GetSecretValueCommand({
            SecretId: KIRO_CREDENTIALS_SECRET_ARN,
          }),
        );
        return { configured: !!secret.SecretString };
      } catch (error) {
        console.error('[getKiroApiKeyStatus] error:', error);
        return { configured: false };
      }
    }

    // Non-AWS path: check if local file exists and is non-empty
    try {
      const filePath = matDataPath('kiro-api-key');
      const content = fs.readFileSync(filePath, 'utf-8').trim();
      return { configured: content.length > 0 };
    } catch {
      return { configured: false };
    }
  });
