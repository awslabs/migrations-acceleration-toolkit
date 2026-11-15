/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
/**
 * ACP (Agent Client Protocol) client for the Kiro CLI.
 *
 * The Kiro CLI exposes a spec-compliant ACP agent via `kiro-cli acp`, which
 * speaks JSON-RPC 2.0 over stdio. This module wraps a single agent subprocess
 * in a {@link ClientSideConnection} and translates the ACP `session/update`
 * notification stream into MAT's {@link InvokeOutput} chunks.
 *
 * Protocol reference: https://agentclientprotocol.com
 */
import { ChildProcessWithoutNullStreams, spawn } from 'child_process';
import path from 'node:path';
import { Readable, Writable } from 'node:stream';

import {
  ClientSideConnection,
  ndJsonStream,
  type Client,
  type RequestPermissionRequest,
  type RequestPermissionResponse,
  type ReadTextFileRequest,
  type ReadTextFileResponse,
  type WriteTextFileRequest,
  type WriteTextFileResponse,
  type SessionNotification,
} from '@agentclientprotocol/sdk';
import fs from 'fs';

import type { InvokeOutput } from './schema.js';

/** ACP protocol version this client negotiates. */
const ACP_PROTOCOL_VERSION = 1;

/**
 * Translate a single ACP `session/update` notification into a MAT
 * {@link InvokeOutput} chunk, or `null` if the update carries no
 * user-facing content (thoughts, plans, mode changes, etc.).
 */
export function mapSessionUpdate(
  update: SessionNotification['update'],
): InvokeOutput | null {
  switch (update.sessionUpdate) {
    case 'agent_message_chunk': {
      // Only text content is rendered in the MAT chat surface today.
      if (update.content.type === 'text') {
        return { message: update.content.text };
      }
      return null;
    }

    case 'tool_call': {
      // The ACP `title` is human-readable ("Reading note.txt:1"); prefer the
      // underlying tool name from Kiro's `_meta` when present so the UI can
      // key off a stable identifier.
      const kiroMeta = update._meta?.kiro as { toolName?: string } | undefined;
      return {
        toolUse: {
          toolUseId: update.toolCallId,
          name: kiroMeta?.toolName ?? update.title,
          input: (update.rawInput ?? {}) as Record<string, unknown>,
        },
      };
    }

    case 'tool_call_update': {
      // We only surface terminal states as tool results; intermediate
      // `pending`/`in_progress` transitions are not rendered separately.
      if (update.status !== 'completed' && update.status !== 'failed') {
        return null;
      }
      return {
        toolResult: {
          toolUseId: update.toolCallId,
          status: update.status === 'completed' ? 'success' : 'error',
          content: toolResultContent(update),
        },
      };
    }

    // Thoughts, plans, available-command lists, and mode changes are not
    // rendered in the MAT chat surface.
    default:
      return null;
  }
}

/**
 * Extract renderable tool-result content from a `tool_call_update`.
 * Prefers ACP structured content blocks; falls back to the raw tool output.
 */
function toolResultContent(
  update: Extract<
    SessionNotification['update'],
    { sessionUpdate: 'tool_call_update' }
  >,
): Record<string, unknown>[] {
  const blocks = update.content ?? [];
  const textParts: Record<string, unknown>[] = [];
  for (const block of blocks) {
    if (block.type === 'content' && block.content.type === 'text') {
      textParts.push({ text: block.content.text });
    }
  }
  if (textParts.length > 0) {
    return textParts;
  }
  if (update.rawOutput && Object.keys(update.rawOutput).length > 0) {
    return [{ text: JSON.stringify(update.rawOutput) }];
  }
  return [];
}

/**
 * A callback invoked for each {@link InvokeOutput} produced during a prompt
 * turn. Returning nothing; the manager is responsible for buffering/streaming.
 */
export type UpdateSink = (output: InvokeOutput) => void;

/**
 * Wraps one `kiro-cli acp` subprocess as an ACP client connection.
 *
 * A connection owns exactly one ACP session and processes one prompt turn at
 * a time (matching MAT's per-chat-session concurrency model). Session updates
 * that arrive during a turn are routed to the currently-registered
 * {@link UpdateSink}.
 */
export class KiroAcpConnection {
  private proc: ChildProcessWithoutNullStreams;
  private conn: ClientSideConnection;
  private acpSessionId: string | null = null;
  private initPromise: Promise<void> | null = null;

  /** Sink for the in-flight prompt turn, if any. */
  private activeSink: UpdateSink | null = null;

  constructor(
    private readonly cwd: string,
    private readonly agentName: string,
  ) {
    // No --trust-all-tools: the custom-agent profile's `allowedTools` is the
    // authorization boundary. Tools it pre-approves run without a prompt;
    // anything else reaches requestPermission and is denied.
    this.proc = spawn('kiro-cli', ['acp', '--agent', this.agentName], {
      stdio: 'pipe',
      cwd: this.cwd,
    });

    this.proc.stderr.on('data', (data: Buffer) => {
      // ACP diagnostics are logged but never parsed for control flow.
      const text = data.toString().trim();
      if (text) {
        console.error(`[kiro-acp:${this.agentName}] ${text}`);
      }
    });

    const stream = ndJsonStream(
      Writable.toWeb(this.proc.stdin) as WritableStream<Uint8Array>,
      Readable.toWeb(this.proc.stdout) as ReadableStream<Uint8Array>,
    );

    this.conn = new ClientSideConnection(() => this.createHandler(), stream);
  }

  /**
   * Build the ACP {@link Client} handler that receives agent-initiated
   * requests and notifications.
   */
  private createHandler(): Client {
    return {
      sessionUpdate: async (params: SessionNotification): Promise<void> => {
        const output = mapSessionUpdate(params.update);
        if (output && this.activeSink) {
          this.activeSink(output);
        }
      },

      // A permission request means the tool is outside the agent profile's
      // `allowedTools`. There is no human in this headless flow to consent, so
      // deny it rather than auto-approving arbitrary tool use.
      requestPermission: async (
        _params: RequestPermissionRequest,
      ): Promise<RequestPermissionResponse> => {
        return { outcome: { outcome: 'cancelled' } };
      },

      readTextFile: async (
        params: ReadTextFileRequest,
      ): Promise<ReadTextFileResponse> => {
        return { content: fs.readFileSync(params.path, 'utf-8') };
      },

      writeTextFile: async (
        params: WriteTextFileRequest,
      ): Promise<WriteTextFileResponse> => {
        fs.mkdirSync(path.dirname(params.path), { recursive: true });
        fs.writeFileSync(params.path, params.content);
        return {};
      },
    };
  }

  /**
   * Perform the ACP handshake and create the session. Idempotent: subsequent
   * calls await the same initialization.
   */
  private async ensureSession(): Promise<void> {
    if (this.initPromise) {
      return this.initPromise;
    }
    this.initPromise = (async () => {
      try {
        await this.conn.initialize({
          protocolVersion: ACP_PROTOCOL_VERSION,
          clientCapabilities: {
            fs: { readTextFile: true, writeTextFile: true },
          },
        });
        // MCP servers are supplied via the agent config (chat-agent.json),
        // which is refreshed by engine registration before the connection is
        // created, so no per-session MCP servers are passed here.
        const { sessionId } = await this.conn.newSession({
          cwd: this.cwd,
          mcpServers: [],
        });
        this.acpSessionId = sessionId;
      } catch (err) {
        // Clear the cached promise so a later call retries the handshake
        // instead of awaiting the same rejected promise forever.
        this.initPromise = null;
        throw err;
      }
    })();
    return this.initPromise;
  }

  /**
   * Send a prompt and stream the resulting {@link InvokeOutput} chunks to
   * `sink`. Resolves when the turn completes.
   */
  public async prompt(message: string, sink: UpdateSink): Promise<void> {
    await this.ensureSession();
    if (!this.acpSessionId) {
      throw new Error('ACP session was not initialized');
    }
    if (this.activeSink) {
      throw new Error('A prompt turn is already in progress for this session');
    }

    this.activeSink = sink;
    try {
      await this.conn.prompt({
        sessionId: this.acpSessionId,
        prompt: [{ type: 'text', text: message }],
      });
    } finally {
      this.activeSink = null;
    }
  }

  public isAlive(): boolean {
    return !this.proc.killed && this.proc.exitCode === null;
  }

  public onExit(handler: (code: number | null) => void): void {
    this.proc.on('exit', handler);
  }

  public destroy(): void {
    if (this.isAlive()) {
      this.proc.kill();
    }
  }
}
