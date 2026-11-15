/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { publicProcedure } from '../init.js';
import {
  ReviewRefineIacInputSchema,
  ReviewRefineIacTaskStateSchema,
  GetReviewRefineIacFilesOutputSchema,
  GetReviewRefineIacFileContentInputSchema,
  GetReviewRefineIacFileContentOutputSchema,
  UpdateReviewRefineIacFileInputSchema,
  UpdateReviewRefineIacFileOutputSchema,
  ResetReviewRefineIacOutputSchema,
  GetReviewRefineIacDownloadOutputSchema,
  SubmitReviewRefineIacInputSchema,
  SubmitReviewRefineIacOutputSchema,
  AgentRefineIacInputSchema,
  AgentRefineIacOutputSchema,
  AgentRefineIacTaskInputSchema,
  AgentRefineIacStatusSchema,
  type IReviewRefineIacTaskState,
  type IAgentRefineIacStatus,
  type IAgentRefineIacProgressUpdate,
} from '../schema/review-refine-iac.js';
import { TaskTokenInputSchema } from '../schema/task.js';
import { runFileAgent } from '../llm/file-agent.js';
import { IAC_AGENT_SYSTEM_PROMPT } from './iac-agent-prompt.js';
import { TRPCError } from '@trpc/server';
import { randomUUID } from 'crypto';
import { promises as fs } from 'fs';
import { join, extname, basename } from 'path';
import {
  listFilesRecursive,
  createZipArchive,
  copyDirectory,
  validateFilePath,
  getLanguageFromExtension,
} from '../utils/iac-files.js';
import { sleep } from '../utils/sleep.js';
import { createTaskStateStore, getTasksDir } from './task-state-store.js';
import { listMigrationEngines } from './inventory-io.js';
import {
  ORACLE_MIGRATION_STRATEGIES,
  SQLSERVER_MIGRATION_STRATEGIES,
} from '../assessment-workflows/types.js';

const DATA_DIR = process.env.DATA_DIR || '/data';

const MIGRATION_STRATEGY_HINT =
  `Oracle: ${ORACLE_MIGRATION_STRATEGIES.join(', ')}; ` +
  `SQL Server: ${SQLSERVER_MIGRATION_STRATEGIES.join(', ')}`;

const { ensureTasksDir, readTaskState, writeTaskState } =
  createTaskStateStore<IReviewRefineIacTaskState>('review-refine-iac');

const { readTaskState: readGenerateIacTaskState } = createTaskStateStore<{
  outputPath?: string;
  archivePath?: string;
  status: string;
}>('generate-iac');

/**
 * Get the file path for an agent task's output log.
 * Stored alongside the task state file in the tasks directory.
 */
function getAgentOutputFilePath(token: string, agentTaskId: string): string {
  const sanitizedToken = token.replace(/[^a-zA-Z0-9-_]/g, '');
  const sanitizedAgentId = agentTaskId.replace(/[^a-zA-Z0-9-_]/g, '');
  return join(
    getTasksDir(),
    `review-refine-iac-${sanitizedToken}-agent-${sanitizedAgentId}.log`,
  );
}

/**
 * Append text to the agent output log file.
 */
async function appendAgentOutput(
  token: string,
  agentTaskId: string,
  text: string,
): Promise<void> {
  const filePath = getAgentOutputFilePath(token, agentTaskId);
  await fs.appendFile(filePath, text, 'utf-8');
}

/**
 * Read the full agent output log file.
 */
async function readAgentOutput(
  token: string,
  agentTaskId: string,
): Promise<string> {
  const filePath = getAgentOutputFilePath(token, agentTaskId);
  try {
    return await fs.readFile(filePath, 'utf-8');
  } catch {
    return '';
  }
}

/**
 * Find the generate-iac task token for a migration by scanning task files.
 *
 * For wave-based execution, every wave runs its own generate-iac task, so we
 * must match on (migrationId, waveId) to pick the one that produced the IaC
 * this wave's Review & Refine step should display. Without a waveId match,
 * picking the first-written task would bleed a different wave's entities into
 * the review UI. When multiple matches exist (e.g. re-runs), prefer the
 * newest by `createdAt`.
 */
async function findGenerateIacTokenForMigration(
  migrationId: string,
  waveId: string | undefined,
): Promise<string | undefined> {
  let files: string[];
  try {
    files = await fs.readdir(getTasksDir());
  } catch {
    return undefined;
  }

  const generateIacFiles = files.filter(
    (f) => f.startsWith('generate-iac-') && f.endsWith('.json'),
  );

  let bestToken: string | undefined;
  let bestCreatedAt = '';
  for (const file of generateIacFiles) {
    try {
      const content = await fs.readFile(join(getTasksDir(), file), 'utf-8');
      const state = JSON.parse(content);
      if (state.migrationId !== migrationId) continue;
      if ((state.waveId || undefined) !== (waveId || undefined)) continue;
      const createdAt: string = state.createdAt || '';
      if (!bestToken || createdAt > bestCreatedAt) {
        bestToken = file.replace(/^generate-iac-/, '').replace(/\.json$/, '');
        bestCreatedAt = createdAt;
      }
    } catch (e) {
      console.warn(`Could not read task state file ${file}.`, e);
    }
  }

  return bestToken;
}

/**
 * reviewRefineIac - User task initiator.
 * Reads the generate-iac task output, copies it to a "refined" working directory,
 * creates an initial zip, and stores task state.
 */
export const reviewRefineIac = publicProcedure
  .input(ReviewRefineIacInputSchema)
  .mutation(async (opts) => {
    const { token, callback, migrationId, waveId } = opts.input;

    await ensureTasksDir();

    // 1. Find the generate-iac task token for this migration + wave.
    //    Matching waveId is important during wave-based execution so the
    //    review UI shows only the IaC generated for this wave's entities.
    const generateIacToken = await findGenerateIacTokenForMigration(
      migrationId,
      waveId,
    );
    if (!generateIacToken) {
      throw new TRPCError({
        code: 'PRECONDITION_FAILED',
        message: `No generate-iac task found for migration ${migrationId}${waveId ? ` wave ${waveId}` : ''}`,
      });
    }

    // 2. Read the generate-iac task state to get the original output path
    let generateIacState: { outputPath?: string; status: string };
    try {
      generateIacState = await readGenerateIacTaskState(generateIacToken);
    } catch {
      throw new TRPCError({
        code: 'PRECONDITION_FAILED',
        message: 'Could not read generate-iac task state',
      });
    }

    if (!generateIacState.outputPath) {
      throw new TRPCError({
        code: 'PRECONDITION_FAILED',
        message: 'Generate IaC task has no output path',
      });
    }

    // 3. Set up paths. Scope the refined working copy under the wave so
    //    each wave's review step has its own editable project and doesn't
    //    accumulate artefacts from prior waves.
    const originalPath = generateIacState.outputPath;
    const waveDir = waveId
      ? join(DATA_DIR, 'migrations', migrationId, 'waves', waveId)
      : join(DATA_DIR, 'migrations', migrationId);
    const refinedPath = join(waveDir, 'iac-refined');
    const archivePath = join(waveDir, 'iac-refined.zip');

    // 4. Copy original to refined (overwrite if exists from previous run)
    await fs.rm(refinedPath, { recursive: true, force: true });
    await copyDirectory(originalPath, refinedPath);

    // 5. Create initial zip
    await createZipArchive(refinedPath, archivePath);

    // 6. Store task state
    const taskState: IReviewRefineIacTaskState = {
      migrationId,
      ...(waveId ? { waveId } : {}),
      callback,
      createdAt: new Date().toISOString(),
      status: 'pending',
      generateIacToken,
      originalPath,
      refinedPath,
      archivePath,
    };

    await writeTaskState(token, taskState);

    console.log(
      `[ReviewRefineIaC] Created task ${token} for migration ${migrationId}`,
    );

    return {};
  });

/**
 * Get the current state of a review-refine-iac task.
 */
export const getReviewRefineIacState = publicProcedure
  .input(TaskTokenInputSchema)
  .output(ReviewRefineIacTaskStateSchema)
  .query(async (opts) => {
    const { token } = opts.input;
    try {
      return await readTaskState(token);
    } catch {
      throw new TRPCError({
        code: 'NOT_FOUND',
        message: `Review & Refine IaC task not found for token: ${token}`,
      });
    }
  });

/**
 * Get the list of files in the refined IaC directory.
 */
export const getReviewRefineIacFiles = publicProcedure
  .input(TaskTokenInputSchema)
  .output(GetReviewRefineIacFilesOutputSchema)
  .query(async (opts) => {
    const { token } = opts.input;
    const state = await readTaskState(token);

    const files = await listFilesRecursive(state.refinedPath);
    return {
      files,
      projectName: basename(state.refinedPath),
    };
  });

/**
 * Get the content of a specific file in the refined IaC directory.
 */
export const getReviewRefineIacFileContent = publicProcedure
  .input(GetReviewRefineIacFileContentInputSchema)
  .output(GetReviewRefineIacFileContentOutputSchema)
  .query(async (opts) => {
    const { token, filePath } = opts.input;
    const state = await readTaskState(token);

    const absolutePath = validateFilePath(filePath, state.refinedPath);
    const content = await fs.readFile(absolutePath, 'utf-8');
    const language = getLanguageFromExtension(extname(filePath));

    return { content, language };
  });

/**
 * Update the content of a file in the refined IaC directory.
 * Regenerates the zip archive after saving.
 */
export const updateReviewRefineIacFile = publicProcedure
  .input(UpdateReviewRefineIacFileInputSchema)
  .output(UpdateReviewRefineIacFileOutputSchema)
  .mutation(async (opts) => {
    const { token, filePath, content } = opts.input;
    const state = await readTaskState(token);

    const absolutePath = validateFilePath(filePath, state.refinedPath);
    await fs.writeFile(absolutePath, content, 'utf-8');

    // Regenerate zip after edit
    await createZipArchive(state.refinedPath, state.archivePath);

    return { success: true };
  });

/**
 * Reset the refined IaC directory back to the original generated version.
 * Deletes the refined directory, re-copies from original, and regenerates zip.
 */
export const resetReviewRefineIac = publicProcedure
  .input(TaskTokenInputSchema)
  .output(ResetReviewRefineIacOutputSchema)
  .mutation(async (opts) => {
    const { token } = opts.input;
    const state = await readTaskState(token);

    // Delete refined directory
    await fs.rm(state.refinedPath, { recursive: true, force: true });

    // Re-copy from original
    await copyDirectory(state.originalPath, state.refinedPath);

    // Regenerate zip
    await createZipArchive(state.refinedPath, state.archivePath);

    console.log(
      `[ReviewRefineIaC] Reset refined IaC for token ${token} to original`,
    );

    return { success: true };
  });

/**
 * Get the download URL for the refined IaC zip archive.
 */
export const getReviewRefineIacDownload = publicProcedure
  .input(TaskTokenInputSchema)
  .output(GetReviewRefineIacDownloadOutputSchema)
  .query(async (opts) => {
    const { token } = opts.input;
    const state = await readTaskState(token);

    return {
      archiveUrl: `/api/downloads/iac-refined/${token}/archive.zip`,
      fileName: `iac-refined-${state.migrationId}.zip`,
    };
  });

/**
 * Submit the review decision. Calls back to MAT to proceed to the next step.
 */
export const submitReviewRefineIac = publicProcedure
  .input(SubmitReviewRefineIacInputSchema)
  .output(SubmitReviewRefineIacOutputSchema)
  .mutation(async (opts) => {
    const { token, approved, message } = opts.input;

    const state = await readTaskState(token);

    if (state.status !== 'pending') {
      throw new TRPCError({
        code: 'BAD_REQUEST',
        message: `Task already completed with status: ${state.status}`,
      });
    }

    const decidedAt = new Date().toISOString();

    // Update task state
    state.status = 'completed';
    state.message = message;
    state.decidedAt = decidedAt;
    await writeTaskState(token, state);

    console.log(
      `[ReviewRefineIaC] Decision for ${token}: ${approved ? 'APPROVED' : 'REJECTED'}`,
    );

    // Call back to MAT
    const callbackBody = approved
      ? {
          token,
          status: 'success' as const,
          output: { approved, message, decidedAt },
        }
      : {
          token,
          status: 'failure' as const,
          error: { code: 'REJECTED', message },
        };

    try {
      const response = await fetch(state.callback, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(callbackBody),
      });

      if (!response.ok) {
        console.error(
          `[ReviewRefineIaC] Callback failed for token ${token}: ${response.status} ${response.statusText}`,
        );
      } else {
        console.log(`[ReviewRefineIaC] Callback successful for token ${token}`);
      }
    } catch (error) {
      console.error(
        `[ReviewRefineIaC] Callback error for token ${token}:`,
        error,
      );
    }

    return { success: true };
  });

// ─── Agent Refine IaC ───────────────────────────────────────────────────────

/**
 * Run the IaC agent in the background.
 * Runs the file-editing agent with its tools confined to the iac-refined
 * directory of this migration.
 */
const IAC_AGENT_TIMEOUT_MS = 300_000;

async function runIacAgent(
  agentTaskId: string,
  token: string,
  prompt: string,
): Promise<void> {
  const startTime = Date.now();

  try {
    console.log(
      `[ReviewRefineIaC:runIacAgent] Loading task state for token=${token}, agentTaskId=${agentTaskId}`,
    );

    const state = await readTaskState(token);

    console.log(
      `[ReviewRefineIaC:runIacAgent] Task state loaded. ` +
        `migrationId=${state.migrationId}, refinedPath=${state.refinedPath}, ` +
        `archivePath=${state.archivePath}`,
    );
    console.log(
      `[ReviewRefineIaC:runIacAgent] Starting IaC agent task ${agentTaskId} for token ${token}`,
    );
    console.log(
      `[ReviewRefineIaC:runIacAgent] Prompt length: ${prompt.length} chars, ` +
        `prompt preview: ${prompt.slice(0, 200)}${prompt.length > 200 ? '...' : ''}`,
    );

    // Persist agent task ID in the task state so the frontend can detect it
    state.activeAgentTaskId = agentTaskId;
    state.activeAgentStatus = 'running';
    await writeTaskState(token, state);

    // Build the full prompt with project path + source-engine context so the
    // agent knows where to read/write files and which database engine(s) the
    // IaC targets. A mixed wave can have more than one.
    const engines = await listMigrationEngines(state.migrationId);
    const engineList = engines.join(', ') || 'unknown';
    const fullPrompt =
      `<project_directory>${state.refinedPath}</project_directory>\n` +
      `<source_engines>${engineList}</source_engines>\n` +
      `The IaC project files are located at the absolute path above, targeting a ${engineList} database migration. ` +
      `Use this path when reading and writing files. ` +
      `Start by listing the directory contents to understand the project structure, then make the requested changes.\n\n` +
      prompt;

    console.log(
      `[ReviewRefineIaC:runIacAgent] Starting file agent with allowedDirectories=[${state.refinedPath}], ` +
        `full prompt length: ${fullPrompt.length} chars`,
    );

    const output = await runFileAgent(IAC_AGENT_SYSTEM_PROMPT, fullPrompt, {
      allowedDirectories: [state.refinedPath],
      timeoutMs: IAC_AGENT_TIMEOUT_MS,
      onText: (text) => {
        // Append to the agent output log file on disk
        appendAgentOutput(token, agentTaskId, text).catch((err) => {
          console.error(
            `[ReviewRefineIaC:runIacAgent] Failed to append agent output:`,
            err,
          );
        });
      },
    });

    const elapsed = Math.round((Date.now() - startTime) / 1000);
    console.log(
      `[ReviewRefineIaC:runIacAgent] IaC agent completed for task ${agentTaskId} in ${elapsed}s. ` +
        `Output length: ${output.length} chars`,
    );
    console.log(
      `[ReviewRefineIaC:runIacAgent] Agent output preview: ${output.slice(0, 300)}${output.length > 300 ? '...' : ''}`,
    );

    // Regenerate zip archive after agent edits
    console.log(
      `[ReviewRefineIaC:runIacAgent] Regenerating zip archive at ${state.archivePath}`,
    );
    await createZipArchive(state.refinedPath, state.archivePath);
    console.log(
      `[ReviewRefineIaC:runIacAgent] Zip archive regenerated successfully`,
    );

    // Update task state to reflect agent completion
    try {
      const updatedState = await readTaskState(token);
      updatedState.activeAgentStatus = 'completed';
      await writeTaskState(token, updatedState);
    } catch {
      // Best effort state update
    }

    console.log(
      `[ReviewRefineIaC:runIacAgent] Agent task ${agentTaskId} marked as completed`,
    );
  } catch (error) {
    const elapsed = Math.round((Date.now() - startTime) / 1000);
    console.error(
      `[ReviewRefineIaC:runIacAgent] IaC agent failed for task ${agentTaskId} after ${elapsed}s:`,
      error,
    );

    const errorMessage =
      error instanceof Error
        ? `${error.message}${error.stack ? `\n${error.stack}` : ''}`
        : String(error);

    console.error(
      `[ReviewRefineIaC:runIacAgent] Full error details: ${errorMessage}`,
    );

    // Update task state to reflect agent failure
    try {
      const updatedState = await readTaskState(token);
      updatedState.activeAgentStatus = 'failed';
      // Also append the error message to the output log
      const errorMsg =
        error instanceof Error
          ? error.message
          : 'IaC agent failed unexpectedly';
      await appendAgentOutput(token, agentTaskId, `\n\n❌ Error: ${errorMsg}`);
      await writeTaskState(token, updatedState);
    } catch {
      // Best effort state update
    }
  }
}

/**
 * agentRefineIac - Invoke the IaC agent to refine generated infrastructure code.
 *
 * Starts a background file-agent run scoped to the iac-refined directory.
 * The agent can read and write files within that directory based on the user's prompt.
 * Returns an agentTaskId that can be used to poll for completion via
 * getAgentRefineIacStatus or subscribe via agentRefineIacProgress.
 */
export const agentRefineIac = publicProcedure
  .meta({
    mcp: {
      enabled: true,
      name: 'agent_refine_iac',
      description:
        'Invoke an AI agent to refine the generated Infrastructure-as-Code (IaC) for a database migration. ' +
        'The agent can read and write files in the refined IaC project directory. ' +
        'The prompt should contain all relevant context about the assessment results including: ' +
        'target platform (e.g. RDS, RDS Custom, EC2), instance type and sizing, storage configuration (type, IOPS, throughput), ' +
        'database engine, edition and version (e.g. Oracle or SQL Server, Enterprise/Standard), ' +
        `migration strategy (${MIGRATION_STRATEGY_HINT}), ` +
        'HA setup (Multi-AZ, read replicas), networking requirements, security group rules, ' +
        'tagging policies, and any specific customisation requests. ' +
        'The more context provided in the prompt, the better the agent can make informed changes to the CDK code. ' +
        'Returns an agentTaskId to poll for completion.',
    },
  })
  .input(AgentRefineIacInputSchema)
  .output(AgentRefineIacOutputSchema)
  .mutation(async (opts) => {
    const { token, prompt } = opts.input;

    console.log(
      `[ReviewRefineIaC:agentRefine] Received request. token=${token}, prompt length=${prompt.length}`,
    );

    // Verify the task exists and is in a valid state
    let state: IReviewRefineIacTaskState;
    try {
      state = await readTaskState(token);
    } catch (err) {
      console.error(
        `[ReviewRefineIaC:agentRefine] Task not found for token=${token}:`,
        err,
      );
      throw new TRPCError({
        code: 'NOT_FOUND',
        message: `Review & Refine IaC task not found for token: ${token}`,
      });
    }

    console.log(
      `[ReviewRefineIaC:agentRefine] Task state loaded. ` +
        `status=${state.status}, migrationId=${state.migrationId}, ` +
        `refinedPath=${state.refinedPath}`,
    );

    if (state.status !== 'pending') {
      console.warn(
        `[ReviewRefineIaC:agentRefine] Task not in refinable state: ${state.status}`,
      );
      throw new TRPCError({
        code: 'BAD_REQUEST',
        message: `Task is not in a refinable state (current status: ${state.status})`,
      });
    }

    // Verify the refined directory exists
    try {
      await fs.access(state.refinedPath);
      console.log(
        `[ReviewRefineIaC:agentRefine] Refined directory verified: ${state.refinedPath}`,
      );
    } catch {
      console.error(
        `[ReviewRefineIaC:agentRefine] Refined directory not found: ${state.refinedPath}`,
      );
      throw new TRPCError({
        code: 'PRECONDITION_FAILED',
        message:
          'Refined IaC directory does not exist. Has the task been initialised?',
      });
    }

    const agentTaskId = randomUUID();

    console.log(
      `[ReviewRefineIaC:agentRefine] Starting background agent task. ` +
        `agentTaskId=${agentTaskId}, token=${token}`,
    );

    // Start the agent in the background (don't await)
    runIacAgent(agentTaskId, token, prompt);

    return {
      agentTaskId,
      status: 'started' as const,
      message:
        'IaC agent task started. Poll getAgentRefineIacStatus or subscribe to agentRefineIacProgress for completion.',
    };
  });

/**
 * getAgentRefineIacStatus - Query the current status of an agent refine task.
 */
export const getAgentRefineIacStatus = publicProcedure
  .meta({
    mcp: {
      enabled: true,
      name: 'get_agent_refine_iac_status',
      description:
        'Get the current status of an IaC agent refinement task. ' +
        'Returns whether the agent is still running, has completed, or has failed.',
    },
  })
  .input(AgentRefineIacTaskInputSchema)
  .output(AgentRefineIacStatusSchema)
  .query(async (opts) => {
    const { token, agentTaskId } = opts.input;

    // Read the task state from disk (works across processes)
    let taskState: IReviewRefineIacTaskState;
    try {
      taskState = await readTaskState(token);
    } catch {
      throw new TRPCError({
        code: 'NOT_FOUND',
        message: `Task not found for token: ${token}`,
      });
    }

    // Verify this is the active agent task
    if (taskState.activeAgentTaskId !== agentTaskId) {
      throw new TRPCError({
        code: 'NOT_FOUND',
        message: `Agent task not found: ${agentTaskId}`,
      });
    }

    const status = taskState.activeAgentStatus ?? 'running';
    const output = await readAgentOutput(token, agentTaskId);

    return {
      status: status as 'running' | 'completed' | 'failed',
      output,
      message:
        status === 'completed'
          ? 'IaC agent has finished editing files.'
          : status === 'failed'
            ? 'IaC agent encountered an error.'
            : 'IaC agent is processing your request...',
    };
  });

/**
 * agentRefineIacProgress - tRPC subscription that streams agent stdout text.
 * Uses a simple polling approach (like other subscriptions in this codebase)
 * to read from the agent output log file on disk and yield incremental text.
 * The UI should display the text in a log/terminal panel and
 * reload the file tree when status becomes 'completed'.
 */
export const agentRefineIacProgress = publicProcedure
  .input(AgentRefineIacTaskInputSchema)
  .subscription(async function* (opts) {
    const { token, agentTaskId } = opts.input;

    // Track how much text we've already sent to avoid re-sending
    let sentLength = 0;

    while (true) {
      // Read status from the task state file on disk
      let taskState: IReviewRefineIacTaskState | undefined;
      try {
        taskState = await readTaskState(token);
      } catch {
        // Task not found yet
      }

      const agentStatus = taskState?.activeAgentStatus;
      const fullText = await readAgentOutput(token, agentTaskId);

      // If there's new text since last yield, send it
      if (fullText.length > sentLength) {
        const newText = fullText.slice(sentLength);
        sentLength = fullText.length;
        yield {
          status: 'running' as const,
          text: newText,
        };
      }

      // Check for terminal states
      if (agentStatus === 'completed' || agentStatus === 'failed') {
        // Send any remaining text
        const finalText = await readAgentOutput(token, agentTaskId);
        const remainingText = finalText.slice(sentLength);
        if (remainingText.length > 0) {
          yield {
            status: 'running' as const,
            text: remainingText,
          };
        }

        // Yield the terminal status
        yield {
          status: agentStatus,
          message:
            agentStatus === 'completed'
              ? 'IaC agent has finished editing files.'
              : 'IaC agent encountered an error.',
        };
        return;
      }

      // If no status yet, yield a waiting update
      if (!agentStatus && sentLength === 0) {
        yield {
          status: 'running' as const,
          message: 'Waiting for agent task to start...',
        };
      }

      // Poll interval
      await sleep(1000);
    }
  });
