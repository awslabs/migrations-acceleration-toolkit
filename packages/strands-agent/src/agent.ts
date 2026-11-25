/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
/**
 * Session manager for the Strands Agents chat agent.
 *
 * Each MAT chat session maps onto one Strands session. A prompt turn builds a
 * fresh `Agent`: its conversation is restored from the session snapshot under
 * `{@link STRANDS_SESSION_DIR}/<userKey>` before the turn and saved back after
 * it, so the history survives agent restarts and a user can only ever resume
 * their own conversations. Building the agent per turn also means the
 * MCP tool set is rediscovered on every prompt, so an engine started after the
 * conversation began is available on the next message.
 *
 * The agent has no built-in tools; the only tools are the MAT platform,
 * UI-action and engine MCP servers discovered by `collectMcpServers`. Nothing
 * else can be called — there is no human in this headless flow to consent.
 */
import {
  Agent,
  BedrockModel,
  FileStorage,
  McpClient,
  SessionManager,
  type AgentResult,
  type AgentStreamEvent,
} from '@strands-agents/sdk';
import path from 'path';
import { AsyncQueue } from './async-queue.js';
import { CHAT_MODEL, MAX_TURNS, STRANDS_SESSION_DIR } from './config.js';
import { mapAgentEvent } from './event-mapper.js';
import { CHAT_USER_HEADER } from './chat-user.js';
import { LOCAL_MCP_SERVER_NAME, collectMcpServers } from './mcp-registry.js';
import type { InvokeOutput } from './schema.js';
import { assertSafeSessionId } from './session-id.js';
import { CHAT_AGENT_SYSTEM_PROMPT } from './system-prompt.js';
import type { ChatAgentBackend, McpServerConfig, SessionRef } from './types.js';

/** A callback invoked for each {@link InvokeOutput} produced during a turn. */
export type UpdateSink = (output: InvokeOutput) => void;

/**
 * Stable agent id. The session snapshot is stored per agent id, so it must be
 * the same on every turn for the conversation to be restored.
 */
const CHAT_AGENT_ID = 'mat-chat';

/** Tool names (and therefore prefixes) may only use these characters on Bedrock. */
const TOOL_NAME_UNSAFE = /[^a-zA-Z0-9_-]/g;

/** An MCP client together with the server name it was registered under. */
export interface NamedMcpClient {
  name: string;
  client: McpClient;
}

/**
 * Build one MCP client per HTTP server of the harness-agnostic registry. The
 * server name becomes the tool prefix (`<server>_<tool>`), which keeps two
 * engines exposing a tool of the same name apart and lets the chat surface
 * render `server/tool` (see `formatToolName`). The registry only produces HTTP
 * servers; a `command` entry is skipped with a warning.
 */
export function toMcpClients(
  servers: Record<string, McpServerConfig>,
): NamedMcpClient[] {
  const clients: NamedMcpClient[] = [];
  for (const [rawName, config] of Object.entries(servers)) {
    if (!config.url) {
      console.warn(
        `MCP server ${rawName} has no url and is skipped (stdio servers are not supported)`,
      );
      continue;
    }
    const name = rawName.replace(TOOL_NAME_UNSAFE, '-');
    clients.push({
      name,
      client: new McpClient({
        url: config.url,
        ...(config.headers && { headers: config.headers }),
        prefix: name,
        // An unreachable server degrades to "its tools are missing" instead of
        // failing the whole turn, mirroring the previous harness.
        continueOnError: true,
      }),
    });
  }
  return clients;
}

/**
 * Describe why a turn ended early, or `undefined` when it completed normally.
 */
export function describeStopReason(result: AgentResult): string | undefined {
  switch (result.stopReason) {
    case 'limitTurns':
      return `The agent stopped after reaching the limit of ${MAX_TURNS} tool-use turns`;
    case 'maxTokens':
      return 'The agent stopped because the model hit its output token limit';
    case 'contentFiltered':
    case 'guardrailIntervened':
      return 'The response was blocked by a content filter';
    default:
      return undefined;
  }
}

export class StrandsSessionManager implements ChatAgentBackend {
  private readonly sessionDir: string;
  /** Sessions with a prompt turn in flight (one turn at a time per session). */
  private readonly inFlight = new Set<string>();

  constructor(sessionDir = STRANDS_SESSION_DIR) {
    this.sessionDir = sessionDir;
  }

  /**
   * Resolve the MCP clients for a turn. Internal (naming) sessions get none;
   * a registry failure degrades to "no tools" rather than failing the turn.
   */
  private async mcpClientsFor(session: SessionRef): Promise<NamedMcpClient[]> {
    const { sessionId } = session;
    if (sessionId.startsWith('internal-')) {
      return [];
    }
    try {
      const { servers, engineNames } = await collectMcpServers();
      if (engineNames.length > 0) {
        console.log(
          `Registered ${engineNames.length} engine MCP server(s) for session ${sessionId}: ${engineNames.join(', ')}`,
        );
      }
      // Only our own UI-action server learns who the user is; engines never do.
      const localServer = servers[LOCAL_MCP_SERVER_NAME];
      if (localServer) {
        localServer.headers = {
          ...localServer.headers,
          [CHAT_USER_HEADER]: session.userKey,
        };
      }
      return toMcpClients(servers);
    } catch (error) {
      console.warn(
        `Failed to collect MCP servers for session ${sessionId}:`,
        error,
      );
      return [];
    }
  }

  private buildAgent(session: SessionRef, mcpClients: NamedMcpClient[]): Agent {
    // Validate everything used as a path segment, including derived ids such as
    // `internal-naming-<id>` handed in by the router.
    assertSafeSessionId(session.userKey);
    assertSafeSessionId(session.sessionId);
    const snapshotDir = path.join(this.sessionDir, session.userKey);
    const region = process.env.AWS_REGION;
    return new Agent({
      id: CHAT_AGENT_ID,
      model: new BedrockModel({
        modelId: CHAT_MODEL,
        ...(region && { region }),
      }),
      systemPrompt: CHAT_AGENT_SYSTEM_PROMPT,
      tools: mcpClients.map((entry) => entry.client),
      sessionManager: new SessionManager({
        sessionId: session.sessionId,
        storage: { snapshot: new FileStorage(snapshotDir) },
      }),
      // Headless service: never echo the conversation to stdout.
      printer: false,
    });
  }

  private logUnhealthyServers(sessionId: string, mcpClients: NamedMcpClient[]) {
    const unhealthy = mcpClients.filter(
      (entry) => entry.client.connectionState !== 'connected',
    );
    if (unhealthy.length > 0) {
      console.warn(
        `MCP servers not connected for session ${sessionId}: ${unhealthy
          .map((entry) => `${entry.name}=${entry.client.connectionState}`)
          .join(', ')}`,
      );
    }
  }

  /**
   * Run one prompt turn, streaming {@link InvokeOutput} chunks to `sink`.
   * Resolves when the turn completes; rejects if the agent fails or stops early.
   */
  private async runTurn(
    message: string,
    session: SessionRef,
    sink: UpdateSink,
  ): Promise<void> {
    const { sessionId } = session;
    const mcpClients = await this.mcpClientsFor(session);
    const serverNames = mcpClients.map((entry) => entry.name);
    const agent = this.buildAgent(session, mcpClients);

    console.log(
      `Starting Strands turn for session ${sessionId} (mcp: ${serverNames.join(', ') || 'none'})`,
    );

    try {
      // Connects the MCP clients, lists their tools and restores the session.
      await agent.initialize();
      this.logUnhealthyServers(sessionId, mcpClients);

      const stream = agent.stream(message, { limits: { turns: MAX_TURNS } });
      let next = await stream.next();
      while (!next.done) {
        const event: AgentStreamEvent = next.value;
        for (const output of mapAgentEvent(event, serverNames)) {
          sink(output);
        }
        next = await stream.next();
      }
      const stoppedEarly = describeStopReason(next.value);
      if (stoppedEarly) {
        throw new Error(stoppedEarly);
      }
    } finally {
      await Promise.all(
        mcpClients.map((entry) =>
          entry.client.disconnect().catch(() => {
            // Already disconnected or never connected.
          }),
        ),
      );
    }
  }

  private async withTurnLock<T>(
    session: SessionRef,
    fn: () => Promise<T>,
  ): Promise<T> {
    const lockKey = `${session.userKey}/${session.sessionId}`;
    if (this.inFlight.has(lockKey)) {
      throw new Error('A prompt turn is already in progress for this session');
    }
    this.inFlight.add(lockKey);
    try {
      return await fn();
    } finally {
      this.inFlight.delete(lockKey);
    }
  }

  /**
   * Send a prompt and stream structured {@link InvokeOutput} chunks.
   */
  public async invokeStream(
    message: string,
    session: SessionRef,
  ): Promise<AsyncIterable<InvokeOutput>> {
    const queue = new AsyncQueue<InvokeOutput>();
    this.withTurnLock(session, () =>
      this.runTurn(message, session, (output) => queue.push(output)),
    )
      .then(() => queue.finish())
      .catch((error: unknown) => {
        queue.abort(error instanceof Error ? error : new Error(String(error)));
      });
    return queue;
  }

  /**
   * Send a prompt and collect the full assistant text response. Used for
   * one-shot internal tasks such as session naming.
   */
  public async invoke(message: string, session: SessionRef): Promise<string> {
    let text = '';
    await this.withTurnLock(session, () =>
      this.runTurn(message, session, (output) => {
        if (output.message) {
          text += output.message;
        }
      }),
    );
    return text;
  }
}

// Singleton instance
export const strandsSessionManager = new StrandsSessionManager();
