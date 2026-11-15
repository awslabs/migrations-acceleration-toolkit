/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import {
  SecretsManagerClient,
  PutSecretValueCommand,
  CreateSecretCommand,
  GetSecretValueCommand,
  DeleteSecretCommand,
} from '@aws-sdk/client-secrets-manager';
import {
  CredentialsSchema,
  type ICredentials,
} from '../schema/sqlserver-collector.js';

// ─── Types ─────────────────────────────────────────────────────────────────────

export interface ICredentialStore {
  saveCredentials(
    connectionId: string,
    username: string,
    password: string,
  ): Promise<void>;
  getCredentials(connectionId: string): Promise<ICredentials>;
  deleteCredentials(connectionId: string): Promise<void>;
}

// ─── Helpers ───────────────────────────────────────────────────────────────────

const DATA_DIR = process.env.DATA_DIR || '/data';
const CONNECTIONS_DIR = path.join(DATA_DIR, 'sqlserver-connections');

function sanitizeId(id: string): string {
  return id.replace(/[^a-zA-Z0-9\-_]/g, '');
}

async function ensureDir(dir: string): Promise<void> {
  await fs.mkdir(dir, { recursive: true });
}

// ─── File Store ────────────────────────────────────────────────────────────────

function createFileStore(): ICredentialStore {
  function credentialPath(connectionId: string): string {
    return path.join(
      CONNECTIONS_DIR,
      `${sanitizeId(connectionId)}.credentials.json`,
    );
  }

  return {
    async saveCredentials(connectionId, username, password) {
      await ensureDir(CONNECTIONS_DIR);
      const filePath = credentialPath(connectionId);
      const data = JSON.stringify({ username, password });
      await fs.writeFile(filePath, data, { mode: 0o600 });
    },

    async getCredentials(connectionId) {
      const filePath = credentialPath(connectionId);
      const raw = await fs.readFile(filePath, 'utf-8');
      return CredentialsSchema.parse(JSON.parse(raw));
    },

    async deleteCredentials(connectionId) {
      const filePath = credentialPath(connectionId);
      try {
        await fs.unlink(filePath);
      } catch (error: unknown) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
          throw error;
        }
      }
    },
  };
}

// ─── Secrets Manager Store ─────────────────────────────────────────────────────

function createSecretsManagerStore(): ICredentialStore {
  const SECRET_PREFIX = 'mat/sqlserver-connections';
  const client = new SecretsManagerClient({});

  function secretName(connectionId: string): string {
    return `${SECRET_PREFIX}/${sanitizeId(connectionId)}`;
  }

  return {
    async saveCredentials(connectionId, username, password) {
      const name = secretName(connectionId);
      const secretValue = JSON.stringify({ username, password });

      try {
        await client.send(
          new PutSecretValueCommand({
            SecretId: name,
            SecretString: secretValue,
          }),
        );
      } catch (error: unknown) {
        if ((error as { name?: string }).name === 'ResourceNotFoundException') {
          await client.send(
            new CreateSecretCommand({ Name: name, SecretString: secretValue }),
          );
        } else {
          throw error;
        }
      }
    },

    async getCredentials(connectionId) {
      const name = secretName(connectionId);

      const response = await client.send(
        new GetSecretValueCommand({ SecretId: name }),
      );

      if (!response.SecretString) {
        throw new Error(`Secret ${name} has no string value`);
      }

      return CredentialsSchema.parse(JSON.parse(response.SecretString));
    },

    async deleteCredentials(connectionId) {
      const name = secretName(connectionId);

      try {
        await client.send(
          new DeleteSecretCommand({
            SecretId: name,
            ForceDeleteWithoutRecovery: true,
          }),
        );
      } catch (error: unknown) {
        if ((error as { name?: string }).name !== 'ResourceNotFoundException') {
          throw error;
        }
      }
    },
  };
}

// ─── Export ────────────────────────────────────────────────────────────────────

export const credentialStore: ICredentialStore =
  process.env.AWS_DEPLOYMENT === '1'
    ? createSecretsManagerStore()
    : createFileStore();
