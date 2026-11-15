/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
/**
 * Image content within a message content block.
 */
export interface ImageContentOutput {
  format: 'png' | 'jpeg' | 'gif' | 'webp';
  source: { bytes: Blob };
}

/**
 * A tool-use request emitted by the agent.
 */
export interface ToolUseOutput {
  input: unknown;
  name: string;
  toolUseId: string;
}

/**
 * The result of a tool execution.
 */
export interface ToolResultOutput {
  content: {
    image?: ImageContentOutput | null;
    json?: unknown;
    text?: string | null;
  }[];
  status: string;
  toolUseId: string;
}

/**
 * A block of content within a message (text, image, or tool interaction).
 */
export interface ContentBlockOutput {
  image?: ImageContentOutput | null;
  text?: string | null;
  toolResult?: ToolResultOutput | null;
  toolUse?: ToolUseOutput | null;
}

/**
 * A message in a conversation with the agent.
 */
export interface MessageOutput {
  content: ContentBlockOutput[];
  role: 'user' | 'assistant';
}

/**
 * A link button sent by the agent via the MCP send_link_button tool.
 */
export interface LinkButtonData {
  href: string;
  linkType: 'internal' | 'external';
  text: string;
}

/**
 * A chunk yielded during a streaming agent invocation.
 */
export interface InvokeChunk {
  message?: string | null;
  toolUse?: {
    toolUseId: string;
    name: string;
    input: Record<string, unknown>;
  } | null;
  toolResult?: {
    toolUseId: string;
    status: string;
    content: Record<string, unknown>[];
  } | null;
  linkButton?: LinkButtonData | null;
}

/**
 * A chat session summary.
 */
export interface ChatSession {
  sessionId: string;
  title?: string;
  createdAt: string;
  updatedAt: string;
}

/**
 * Result of listing sessions.
 */
export interface ListSessionsResult {
  sessions: ChatSession[];
  cursor?: string;
}

/**
 * Result of listing messages.
 */
export interface ListMessagesResult {
  messages: MessageOutput[];
}

/**
 * Subscription handle returned by invoke, allowing the caller to unsubscribe.
 */
export interface InvokeSubscription {
  unsubscribe: () => void;
}

/**
 * The common interface that both agent implementations must provide.
 * AgentChatDrawer uses this interface to be agent-agnostic.
 */
/**
 * Optional metadata about the user's current context in the MAT console.
 */
export interface InvokeMetadata {
  currentUrl?: string;
}

/**
 * The common interface that both agent implementations must provide.
 * AgentChatDrawer uses this interface to be agent-agnostic.
 */
export interface ChatAgentAdapter {
  /**
   * List chat sessions. Returns a promise for paginated results.
   */
  listSessions: (cursor?: string) => Promise<ListSessionsResult>;

  /**
   * List messages for a given session.
   */
  listMessages: (sessionId: string) => Promise<ListMessagesResult>;

  /**
   * Invoke the agent with a message, streaming back chunks.
   * Optionally includes metadata about the user's current page context.
   * Returns a subscription handle that can be unsubscribed.
   */
  invoke: (
    message: string,
    sessionId: string,
    callbacks: {
      onChunk: (chunk: InvokeChunk) => void;
      onComplete: () => void;
      onError: (error: Error) => void;
    },
    metadata?: InvokeMetadata,
  ) => InvokeSubscription;
}
