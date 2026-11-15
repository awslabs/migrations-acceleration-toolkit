/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { ZodError } from 'zod';
import {
  SqlServerConnectionConfigSchema,
  type ISqlServerConnectionConfig,
  type ICreateConnectionInput,
  type IUpdateConnectionInput,
} from '../schema/sqlserver-collector.js';
import { credentialStore } from './credential-store.js';

// ─── Helpers ───────────────────────────────────────────────────────────────────

const DATA_DIR = process.env.DATA_DIR || '/data';
const CONNECTIONS_DIR = path.join(DATA_DIR, 'sqlserver-connections');

function sanitizeId(id: string): string {
  return id.replace(/[^a-zA-Z0-9\-_]/g, '');
}

async function ensureDir(dir: string): Promise<void> {
  await fs.mkdir(dir, { recursive: true });
}

function configPath(connectionId: string): string {
  return path.join(CONNECTIONS_DIR, `${sanitizeId(connectionId)}.json`);
}

// ─── CRUD ──────────────────────────────────────────────────────────────────────

export async function listConnections(): Promise<ISqlServerConnectionConfig[]> {
  await ensureDir(CONNECTIONS_DIR);

  const entries = await fs.readdir(CONNECTIONS_DIR);
  const configFiles = entries.filter(
    (f) => f.endsWith('.json') && !f.endsWith('.credentials.json'),
  );

  const results: ISqlServerConnectionConfig[] = [];
  for (const file of configFiles) {
    try {
      const raw = await fs.readFile(path.join(CONNECTIONS_DIR, file), 'utf-8');
      results.push(SqlServerConnectionConfigSchema.parse(JSON.parse(raw)));
    } catch (error) {
      if (error instanceof SyntaxError || error instanceof ZodError) {
        // Skip files with invalid JSON or non-conforming schema
        continue;
      }
      throw error;
    }
  }

  return results;
}

export async function getConnection(
  id: string,
): Promise<ISqlServerConnectionConfig> {
  const raw = await fs.readFile(configPath(id), 'utf-8');
  return SqlServerConnectionConfigSchema.parse(JSON.parse(raw));
}

export async function createConnection(
  input: ICreateConnectionInput,
): Promise<ISqlServerConnectionConfig> {
  await ensureDir(CONNECTIONS_DIR);

  const id = randomUUID();
  const now = new Date().toISOString();

  const { password, ...configFields } = input;

  await credentialStore.saveCredentials(id, configFields.username, password);

  const config: ISqlServerConnectionConfig = {
    ...configFields,
    id,
    createdAt: now,
    updatedAt: now,
  };

  await fs.writeFile(configPath(id), JSON.stringify(config, null, 2));

  return config;
}

export async function updateConnection(
  input: IUpdateConnectionInput,
): Promise<ISqlServerConnectionConfig> {
  const existing = await getConnection(input.id);

  const { id, password, ...updates } = input;

  const filteredUpdates = Object.fromEntries(
    Object.entries(updates).filter(([, v]) => v !== undefined),
  );

  const updatedConfig: ISqlServerConnectionConfig = {
    ...existing,
    ...filteredUpdates,
    id: existing.id,
    createdAt: existing.createdAt,
    updatedAt: new Date().toISOString(),
  };

  if (password !== undefined || updates.username !== undefined) {
    await credentialStore.saveCredentials(
      existing.id,
      updatedConfig.username,
      password ?? (await credentialStore.getCredentials(existing.id)).password,
    );
  }

  await fs.writeFile(
    configPath(existing.id),
    JSON.stringify(updatedConfig, null, 2),
  );

  return updatedConfig;
}

export async function deleteConnection(id: string): Promise<void> {
  await credentialStore.deleteCredentials(id);

  try {
    await fs.unlink(configPath(id));
  } catch (error: unknown) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
      throw error;
    }
  }
}
