/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import type { InvokeOutput } from './schema.js';

/**
 * An MCP server reachable over HTTP, as discovered by {@link collectMcpServers}.
 * Harness-specific code maps this onto its own configuration format (the kiro
 * agent profile, Strands `McpClient`s, ...).
 */
export interface McpServerConfig {
  command?: string;
  args?: string[];
  url?: string;
  headers?: Record<string, string>;
}

/**
 * A chat session addressed by its owner and id. Both are path segments on
 * disk: `chat/sessions/<userKey>/<sessionId>` for the message history and
 * `chat/strands/<userKey>/<sessionId>` for the model's conversation snapshot.
 * The user key comes from `chatUserKey`.
 */
export interface SessionRef {
  userKey: string;
  sessionId: string;
}

/**
 * The harness-facing contract of a MAT chat agent.
 *
 * The shared tRPC router ({@link createAppRouter}) only depends on this
 * interface; each agent runtime (kiro-cli over ACP, Strands Agents, ...)
 * provides an implementation that turns a prompt into a stream of
 * {@link InvokeOutput} chunks.
 */
export interface ChatAgentBackend {
  /**
   * Send a prompt to the conversation `session` and stream structured
   * {@link InvokeOutput} chunks. The returned iterable completes when the turn
   * ends and rejects if the harness fails.
   */
  invokeStream(
    message: string,
    session: SessionRef,
  ): Promise<AsyncIterable<InvokeOutput>>;

  /**
   * Send a prompt and collect the full assistant text. Used for one-shot
   * internal tasks such as session naming (`internal-*` session ids).
   */
  invoke(message: string, session: SessionRef): Promise<string>;
}
