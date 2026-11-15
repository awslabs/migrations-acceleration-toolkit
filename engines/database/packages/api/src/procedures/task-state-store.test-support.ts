/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { afterEach, beforeEach, vi, type Mock } from 'vitest';
import { promises as fs } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { randomUUID } from 'crypto';
import type { TRPCCreateRouterOptions } from '@trpc/server';
import { t } from '../init.js';

export const TASK_CALLBACK = 'http://orchestrator.local/callback';

export interface ITaskTestEnv {
  /** This test's DATA_DIR, removed after it. */
  readonly dataDir: string;
  /** Stands in for the orchestrator, answering every callback with a 200. */
  readonly fetch: Mock<typeof fetch>;
  /** The bodies of the callbacks the tasks have sent, oldest first. */
  callbacks(): ReturnType<typeof JSON.parse>[];
}

/** Gives each test its own DATA_DIR and a fetch that answers the task callbacks. */
export function useTaskTestEnv(): ITaskTestEnv {
  const fetchMock = vi.fn<typeof fetch>();
  const env = {
    dataDir: '',
    fetch: fetchMock,
    callbacks: () =>
      fetchMock.mock.calls.map(([, init]) => JSON.parse(String(init?.body))),
  };
  beforeEach(async () => {
    env.dataDir = await fs.mkdtemp(join(tmpdir(), 'mat-db-test-'));
    vi.stubEnv('DATA_DIR', env.dataDir);
    fetchMock
      .mockReset()
      .mockImplementation(async () => new Response(null, { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
  });
  afterEach(async () => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    await fs.rm(env.dataDir, { recursive: true, force: true });
  });
  return env;
}

/** Calls a task's procedures the way the router mounts them. */
export function taskCaller<TProcedures extends TRPCCreateRouterOptions>(
  procedures: TProcedures,
) {
  return t.createCallerFactory(t.router(procedures))({});
}

interface ITaskInit {
  token: string;
  callback: string;
  migrationId: string;
  waveId?: string;
  input: Record<string, unknown>;
}

/** Starts a task the way the orchestrator does, and returns its token. */
export async function startTask(
  caller: { init(input: ITaskInit): Promise<unknown> },
  migrationId: string,
  {
    token = randomUUID(),
    waveId,
    ...input
  }: { token?: string; waveId?: string; [name: string]: unknown } = {},
): Promise<string> {
  await caller.init({
    token,
    callback: TASK_CALLBACK,
    migrationId,
    ...(waveId ? { waveId } : {}),
    input,
  });
  return token;
}
