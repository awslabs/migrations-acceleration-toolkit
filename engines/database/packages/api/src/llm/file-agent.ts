/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
/**
 * An agent that edits files on behalf of the user, confined to a set of
 * directories. Used to refine the generated IaC project: the model gets three
 * tools (list a directory, read a file, write a file) and every path they
 * receive is checked against the allowed directories before touching disk.
 *
 * The assistant's text and a one-line note per tool call are streamed to
 * `onText` so the caller can show progress the way the previous CLI output did.
 */
import type { AgentStreamEvent } from '@strands-agents/sdk';
import { promises as fs } from 'fs';
import { basename, dirname, resolve, sep } from 'path';
import { z } from 'zod';
import { describeEarlyStop, newBedrockModel } from './bedrock-agent.js';
import { loadSdk } from './sdk.js';

export interface FileAgentOptions {
  /** Absolute directories the tools may list, read and write. */
  allowedDirectories: string[];
  /** Whole-run time limit. */
  timeoutMs: number;
  /** Cap on model-call turns; each tool round trip is one turn. */
  maxTurns?: number;
  /** Receives assistant text and tool-call notes as they happen. */
  onText: (text: string) => void;
}

const DEFAULT_MAX_TURNS = 40;

/** Files larger than this are not handed to the model in one piece. */
const MAX_READ_BYTES = 512 * 1024;

export class PathNotAllowedError extends Error {
  constructor(requested: string) {
    super(`Path is outside the allowed directories: ${requested}`);
    this.name = 'PathNotAllowedError';
  }
}

function isInside(path: string, directory: string): boolean {
  return path === directory || path.startsWith(directory + sep);
}

/**
 * Resolve a path the model asked for and make sure it stays inside one of the
 * allowed directories. A relative path is taken relative to the first allowed
 * directory (the IaC project root). Symlinks are followed on the nearest
 * existing ancestor so a link pointing out of the project cannot be used as an
 * escape hatch.
 */
export async function resolveAllowedPath(
  requested: string,
  allowedDirectories: string[],
): Promise<string> {
  const roots = allowedDirectories.map((dir) => resolve(dir));
  const candidate = resolve(roots[0], requested);

  const inSomeRoot = roots.some((root) => isInside(candidate, root));
  if (!inSomeRoot) {
    throw new PathNotAllowedError(requested);
  }

  const realCandidate = await realpathOfNearestExisting(candidate);
  const realRoots = await Promise.all(
    roots.map((root) => realpathOfNearestExisting(root)),
  );
  const realInSomeRoot = realRoots.some((root) =>
    isInside(realCandidate, root),
  );
  if (!realInSomeRoot) {
    throw new PathNotAllowedError(requested);
  }
  return candidate;
}

/**
 * The real path of `path`, or of its closest existing ancestor with the
 * missing tail appended. Lets a not-yet-created file be checked too.
 */
async function realpathOfNearestExisting(path: string): Promise<string> {
  let existing = path;
  const missingTail: string[] = [];
  while (!(await exists(existing))) {
    const parent = dirname(existing);
    const reachedFilesystemRoot = parent === existing;
    if (reachedFilesystemRoot) {
      return path;
    }
    missingTail.unshift(basename(existing));
    existing = parent;
  }
  const real = await fs.realpath(existing);
  return resolve(real, ...missingTail);
}

async function exists(path: string): Promise<boolean> {
  try {
    await fs.lstat(path);
    return true;
  } catch {
    return false;
  }
}

/**
 * Build the three file tools, each bound to the allowed directories.
 */
export async function scopedFileTools(allowedDirectories: string[]) {
  const { tool } = await loadSdk();
  const listDirectory = tool({
    name: 'list_directory',
    description:
      'List the entries of a directory inside the project. Directories are suffixed with "/".',
    inputSchema: z.object({
      path: z.string().describe('Absolute path of the directory'),
    }),
    callback: async ({ path }) => {
      const target = await resolveAllowedPath(path, allowedDirectories);
      const entries = await fs.readdir(target, { withFileTypes: true });
      return entries
        .map((entry) => (entry.isDirectory() ? `${entry.name}/` : entry.name))
        .sort();
    },
  });

  const readFile = tool({
    name: 'read_file',
    description: 'Read a UTF-8 text file inside the project.',
    inputSchema: z.object({
      path: z.string().describe('Absolute path of the file'),
    }),
    callback: async ({ path }) => {
      const target = await resolveAllowedPath(path, allowedDirectories);
      const stat = await fs.stat(target);
      if (stat.size > MAX_READ_BYTES) {
        throw new Error(
          `File is too large to read (${stat.size} bytes, limit ${MAX_READ_BYTES})`,
        );
      }
      return fs.readFile(target, 'utf-8');
    },
  });

  const writeFile = tool({
    name: 'write_file',
    description:
      'Create or overwrite a UTF-8 text file inside the project with the given content. Parent directories are created as needed.',
    inputSchema: z.object({
      path: z.string().describe('Absolute path of the file'),
      content: z.string().describe('Full new content of the file'),
    }),
    callback: async ({ path, content }) => {
      const target = await resolveAllowedPath(path, allowedDirectories);
      await fs.mkdir(dirname(target), { recursive: true });
      await fs.writeFile(target, content, 'utf-8');
      return `Wrote ${content.length} characters to ${target}`;
    },
  });

  return { listDirectory, readFile, writeFile };
}

/**
 * One line describing a tool call, e.g. `[write_file] /data/.../lib/db-stack.ts`.
 */
function describeToolCall(name: string, input: unknown): string {
  const path =
    input && typeof input === 'object' && 'path' in input
      ? String((input as { path: unknown }).path)
      : '';
  return `\n[${name}] ${path}\n`;
}

function textOf(event: AgentStreamEvent): string | undefined {
  if (event.type === 'modelStreamUpdateEvent') {
    const modelEvent = event.event;
    if (
      modelEvent.type === 'modelContentBlockDeltaEvent' &&
      modelEvent.delta.type === 'textDelta' &&
      modelEvent.delta.text
    ) {
      return modelEvent.delta.text;
    }
    return undefined;
  }
  if (event.type === 'contentBlockEvent') {
    const block = event.contentBlock;
    if (block.type === 'toolUseBlock') {
      return describeToolCall(block.name, block.input);
    }
    return undefined;
  }
  if (event.type === 'toolResultEvent') {
    if (event.result.status === 'error') {
      const message = event.result.content
        .map((part) => (part.type === 'textBlock' ? part.text : ''))
        .join('');
      return `[tool error] ${message}\n`;
    }
    return undefined;
  }
  return undefined;
}

/**
 * Run the file-editing agent to completion and return everything it said.
 */
export async function runFileAgent(
  systemPrompt: string,
  userPrompt: string,
  options: FileAgentOptions,
): Promise<string> {
  const maxTurns = options.maxTurns ?? DEFAULT_MAX_TURNS;
  const { Agent } = await loadSdk();
  const tools = await scopedFileTools(options.allowedDirectories);
  const agent = new Agent({
    model: await newBedrockModel(),
    systemPrompt,
    tools: Object.values(tools),
    // Headless service: never echo the conversation to stdout.
    printer: false,
  });

  let transcript = '';
  const stream = agent.stream(userPrompt, {
    cancelSignal: AbortSignal.timeout(options.timeoutMs),
    limits: { turns: maxTurns },
  });
  let next = await stream.next();
  while (!next.done) {
    const text = textOf(next.value);
    if (text) {
      transcript += text;
      options.onText(text);
    }
    next = await stream.next();
  }

  const stoppedEarly = describeEarlyStop(next.value, maxTurns);
  if (stoppedEarly) {
    throw new Error(stoppedEarly);
  }
  return transcript.trim();
}
