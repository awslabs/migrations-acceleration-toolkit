/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
/**
 * Session manager for the Kiro ACP agent.
 *
 * Each MAT chat session is backed by one long-lived `kiro-cli acp`
 * subprocess wrapped in a {@link KiroAcpConnection}. Prompts are sent over
 * the Agent Client Protocol and the structured `session/update` stream is
 * surfaced as {@link InvokeOutput} chunks.
 */
import fs from 'fs';
import path from 'path';
import { registerEngines } from './engine-registration.js';
import { KiroAcpConnection } from './acp-client.js';
import type { InvokeOutput } from './schema.js';

/**
 * Async queue that bridges callback-based ACP updates into an async iterator.
 */
class AsyncQueue<T> {
  private queue: T[] = [];
  private resolve: ((value: IteratorResult<T>) => void) | null = null;
  private done = false;
  private error: Error | null = null;

  push(value: T): void {
    if (this.done) return;
    if (this.resolve) {
      const resolve = this.resolve;
      this.resolve = null;
      resolve({ value, done: false });
    } else {
      this.queue.push(value);
    }
  }

  finish(): void {
    this.done = true;
    if (this.resolve) {
      const resolve = this.resolve;
      this.resolve = null;
      resolve({ value: undefined as unknown as T, done: true });
    }
  }

  abort(err: Error): void {
    this.error = err;
    this.done = true;
    if (this.resolve) {
      const resolve = this.resolve;
      this.resolve = null;
      resolve({ value: undefined as unknown as T, done: true });
    }
  }

  [Symbol.asyncIterator](): AsyncIterator<T> {
    return {
      next: (): Promise<IteratorResult<T>> => {
        if (this.error) {
          return Promise.reject(this.error);
        }
        if (this.queue.length > 0) {
          return Promise.resolve({ value: this.queue.shift()!, done: false });
        }
        if (this.done) {
          return Promise.resolve({
            value: undefined as unknown as T,
            done: true,
          });
        }
        return new Promise<IteratorResult<T>>((resolve) => {
          this.resolve = resolve;
        });
      },
    };
  }
}

/** The kiro agent config name registered in `~/.kiro/agents`. */
const CHAT_AGENT_NAME = 'chat-agent';

// TODO: session path
const SESSION_PATH = '/tmp/mat/chat/sessions';

export class KiroSessionManager {
  private sessionPath: string;
  private connections: Map<string, KiroAcpConnection>;

  constructor(sessionPath = SESSION_PATH) {
    this.sessionPath = sessionPath;
    this.connections = new Map<string, KiroAcpConnection>();
  }

  private async getConnection(sessionId: string): Promise<KiroAcpConnection> {
    const existing = this.connections.get(sessionId);
    if (existing && existing.isAlive()) {
      console.log(`Found existing ACP connection for ${sessionId}`);
      return existing;
    }

    console.log(
      `No live ACP connection for ${sessionId}, creating new connection`,
    );

    const sessionDir = path.join(this.sessionPath, sessionId);
    if (!fs.existsSync(sessionDir)) {
      console.log(`Session directory doesn't exist for ${sessionId}, creating`);
      fs.mkdirSync(sessionDir, { recursive: true });
    }

    // Register engine MCP servers into the agent config before the agent
    // starts (skip for internal naming sessions). The agent reads this config
    // at `session/new` time.
    if (!sessionId.startsWith('internal-')) {
      try {
        const result = await registerEngines();
        if (result.success && result.count > 0) {
          console.log(
            `Registered ${result.count} engine MCP server(s) for session ${sessionId}: ${result.registeredEngines.join(', ')}`,
          );
        } else if (!result.success) {
          console.warn(
            `Failed to register engine MCP servers for session ${sessionId}: ${result.error}`,
          );
        }
      } catch (error) {
        console.warn(
          `Error during engine MCP registration for session ${sessionId}:`,
          error,
        );
      }
    }

    const connection = new KiroAcpConnection(sessionDir, CHAT_AGENT_NAME);
    connection.onExit((code) => {
      console.log(
        `ACP process exited for session ${sessionId} with code ${code}. Removed from connection list`,
      );
      this.connections.delete(sessionId);
    });

    this.connections.set(sessionId, connection);
    console.log(`Created and stored new ACP connection for ${sessionId}`);
    return connection;
  }

  /**
   * Send a prompt and stream structured {@link InvokeOutput} chunks.
   */
  public async invokeStream(
    message: string,
    sessionId: string,
  ): Promise<AsyncIterable<InvokeOutput>> {
    const connection = await this.getConnection(sessionId);
    const queue = new AsyncQueue<InvokeOutput>();

    connection
      .prompt(message, (output) => queue.push(output))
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
  public async invoke(message: string, sessionId: string): Promise<string> {
    const connection = await this.getConnection(sessionId);
    let text = '';
    await connection.prompt(message, (output) => {
      if (output.message) {
        text += output.message;
      }
    });
    return text;
  }
}

// Singleton instance
export const kiroSessionManager = new KiroSessionManager();
