/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { afterAll, beforeAll, beforeEach, vi } from 'vitest';
import { promises as fs, readFileSync } from 'fs';
import { createServer } from 'http';
import type { AddressInfo } from 'net';
import { tmpdir } from 'os';
import { join, resolve } from 'path';
import { WorkflowOrchestrator } from './orchestrator.js';
import type { StoredTaskDefinition } from './task-manager.js';

export interface WorkflowHarnessOptions {
  /** The engine every task belongs to. */
  engine?: string;
  /** What the stub engine answers each sync task, by its name. */
  syncTasks?: Record<string, () => unknown>;
  /** BPMN XML by workflow id. */
  workflows: Record<string, string>;
}

type Input = Record<string, unknown>;
type TaskType = StoredTaskDefinition['type'];

const taskPath = (task: string) => `/api/${task}.init`;

const TASK_TYPES: Record<string, TaskType> = {
  userTask: 'user',
  sendTask: 'async',
  serviceTask: 'sync',
};

/** The engine's tasks the workflows implement, each with its type. */
function tasksOf(engine: string, workflows: string[]): Map<string, TaskType> {
  const implementation = new RegExp(
    `<bpmn:(userTask|sendTask|serviceTask)\\b[^>]*\\bimplementation="${engine}:([^"]+)"`,
    'g',
  );
  return new Map(
    workflows.flatMap((xml) =>
      [...xml.matchAll(implementation)].map(
        ([, element, task]): [string, TaskType] => [task, TASK_TYPES[element]],
      ),
    ),
  );
}

/** The callback message each receive task waits for, by the receive task's id. */
function messagesOf(workflows: string[]): Map<string, string> {
  const receiveTask =
    /<bpmn:receiveTask\b[^>]*\bid="([^"]+)"[^>]*\bmessageRef="([^"]+)"/g;
  return new Map(
    workflows.flatMap((xml) =>
      [...xml.matchAll(receiveTask)].map(
        ([, id, message]): [string, string] => [id, message],
      ),
    ),
  );
}

export function readDatabaseWorkflow(fileName: string): string {
  return readFileSync(
    resolve(
      __dirname,
      '../../../../engines/database/packages/api/src/workflows',
      fileName,
    ),
    'utf-8',
  );
}

/**
 * A real WorkflowOrchestrator over a temp directory, the tasks the workflows
 * implement served by a stub engine on loopback that answers `{}` to all but
 * the sync tasks given. Registers the hooks that start and stop it.
 */
export function workflowHarness({
  engine = 'mat-database',
  syncTasks = {},
  workflows,
}: WorkflowHarnessOptions) {
  let root: string;
  let tasksDir: string;
  let orchestrator: WorkflowOrchestrator;

  const messages = messagesOf(Object.values(workflows));
  const answers = new Map(
    Object.entries(syncTasks).map(([task, answer]) => [taskPath(task), answer]),
  );
  const requests: { path: string; input: Input }[] = [];
  const server = createServer((req, res) => {
    let body = '';
    req.on('data', (chunk) => (body += chunk));
    req.on('end', () => {
      const path = req.url ?? '';
      requests.push({ path, input: body ? JSON.parse(body).input : {} });
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(answers.get(path)?.() ?? {}));
    });
  });

  async function seedTask(taskName: string, type: TaskType) {
    const port = (server.address() as AddressInfo).port;
    const task: StoredTaskDefinition = {
      name: `${engine}:${taskName}`,
      engineName: engine,
      taskName,
      type,
      path: taskPath(taskName),
      description: taskName,
      protocol: 'rest-json',
      engineUrl: `http://127.0.0.1:${port}`,
      discoveredAt: new Date().toISOString(),
    };
    await fs.writeFile(
      join(tasksDir, engine, `${taskName}.json`),
      JSON.stringify(task),
      'utf-8',
    );
  }

  beforeAll(async () => {
    root = await fs.mkdtemp(join(tmpdir(), 'mat-orchestrator-'));
    tasksDir = join(root, 'tasks');
    orchestrator = new WorkflowOrchestrator({
      workflowStorePath: join(root, 'workflows'),
      dataStorePath: join(root, 'data'),
      tasksStorePath: tasksDir,
      taskInstancesStorePath: join(root, 'task-instances'),
      pendingMessagesStorePath: join(root, 'pending-messages'),
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
    await fs.mkdir(join(tasksDir, engine), { recursive: true });
    for (const [task, type] of tasksOf(engine, Object.values(workflows))) {
      await seedTask(task, type);
    }
    for (const [workflowId, xml] of Object.entries(workflows)) {
      await orchestrator
        .getWorkflowStore()
        .createWorkflowWithId({ workflowId, name: workflowId, xml });
    }
  });

  beforeEach(() => {
    requests.length = 0;
  });

  afterAll(async () => {
    await new Promise<void>((r) => server.close(() => r()));
    await fs.rm(root, { recursive: true, force: true });
  });

  /** The id of the item waiting on `elementId`, once there is one. */
  function waitForItem(
    instanceId: string,
    elementId: string,
    excludeItemId?: string,
  ): Promise<string> {
    return vi.waitFor(
      async () => {
        const instance = await orchestrator.getExecutionInstance(instanceId);
        const item = instance.items.find(
          (it) =>
            it.elementId === elementId &&
            it.status === 'wait' &&
            it.id !== excludeItemId,
        );
        if (!item) {
          throw new Error(
            `Timed out waiting for ${elementId}; status=${instance.status} items=` +
              instance.items.map((i) => `${i.elementId}:${i.status}`).join(','),
          );
        }
        return item.id;
      },
      { timeout: 15_000, interval: 250 },
    );
  }

  /** Proceeds with a user task once it is waiting. */
  async function proceed(
    instanceId: string,
    elementId: string,
    output: Input = {},
  ) {
    await orchestrator.invokeItem(
      instanceId,
      await waitForItem(instanceId, elementId),
      output,
    );
  }

  /** The callback message the receive task `receiveElementId` waits for. */
  function messageOf(receiveElementId: string): string {
    const message = messages.get(receiveElementId);
    if (!message) {
      throw new Error(`No receive task ${receiveElementId} in the workflows`);
    }
    return message;
  }

  /** Delivers an async task's callback once its receive task is waiting. */
  async function finish(
    instanceId: string,
    receiveElementId: string,
    output: Input = {},
  ) {
    await waitForItem(instanceId, receiveElementId);
    await orchestrator.deliverMessage(
      instanceId,
      messageOf(receiveElementId),
      output,
    );
  }

  /** The input the engine was sent for each of the current test's calls to `task`. */
  function inputsTo(task: string): Input[] {
    return requests
      .filter((request) => request.path === taskPath(task))
      .map((request) => request.input);
  }

  return {
    /** The orchestrator, once the hooks have started it. */
    orchestrator: () => orchestrator,
    waitForItem,
    proceed,
    messageOf,
    finish,
    inputsTo,
  };
}
