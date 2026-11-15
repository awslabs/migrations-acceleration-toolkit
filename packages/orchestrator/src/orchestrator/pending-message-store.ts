/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { promises as fs } from 'fs';
import { join } from 'path';
import { atomicWriteFile, matDataPath } from ':mat/common';

/**
 * A pending message buffered for a receive task that hasn't entered wait yet.
 */
export interface PendingMessage {
  /** The BPMN message ID (messageRef) */
  messageId: string;
  /** The callback output data */
  data: Record<string, unknown>;
  /** ISO timestamp when the message was buffered */
  bufferedAt: string;
}

/**
 * PendingMessageStore
 *
 * Filesystem-based store for pending messages that arrive before their
 * corresponding receive task enters the wait state.
 *
 * This store is **separate** from the bpmn-server instance data so that
 * concurrent saves from the execution engine cannot overwrite buffered
 * messages. Each execution instance gets its own JSON file:
 *
 *   `$MAT_DATA_DIR/pending-messages/{instanceId}.json`
 *
 * The file contains a map of messageId → PendingMessage.
 *
 * Race condition this solves:
 * When an async task completes very quickly (before the workflow engine
 * transitions from the send task to the receive task), the callback
 * arrives and calls deliverMessage(). At that point, no receive task is
 * waiting yet. The message is buffered here. When the receive task
 * eventually enters wait, the auto-resume hook in the AppDelegate reads
 * from this store and signals the token immediately.
 */
export class PendingMessageStore {
  private readonly basePath: string;

  constructor(basePath = matDataPath('pending-messages')) {
    this.basePath = basePath;
  }

  /**
   * Buffer a pending message for an instance.
   * If a message with the same messageId already exists, it is overwritten.
   */
  async put(
    instanceId: string,
    messageId: string,
    data: Record<string, unknown>,
  ): Promise<void> {
    const messages = await this.loadAll(instanceId);
    messages[messageId] = {
      messageId,
      data,
      bufferedAt: new Date().toISOString(),
    };
    await this.saveAll(instanceId, messages);
  }

  /**
   * Consume (read and delete) a pending message for an instance.
   * Returns the message data if found, or null if no pending message exists.
   */
  async consume(
    instanceId: string,
    messageId: string,
  ): Promise<Record<string, unknown> | null> {
    const messages = await this.loadAll(instanceId);
    const pending = messages[messageId];
    if (!pending) return null;

    delete messages[messageId];

    // Clean up: remove the file if no more pending messages
    if (Object.keys(messages).length === 0) {
      await this.deleteFile(instanceId);
    } else {
      await this.saveAll(instanceId, messages);
    }

    return pending.data;
  }

  /**
   * Check if a pending message exists for an instance and messageId.
   */
  async has(instanceId: string, messageId: string): Promise<boolean> {
    const messages = await this.loadAll(instanceId);
    return messageId in messages;
  }

  /**
   * Load all pending messages for an instance.
   */
  private async loadAll(
    instanceId: string,
  ): Promise<Record<string, PendingMessage>> {
    const filePath = this.getFilePath(instanceId);
    try {
      const content = await fs.readFile(filePath, 'utf-8');
      return JSON.parse(content) as Record<string, PendingMessage>;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        return {};
      }
      throw error;
    }
  }

  /**
   * Save all pending messages for an instance.
   */
  private async saveAll(
    instanceId: string,
    messages: Record<string, PendingMessage>,
  ): Promise<void> {
    await fs.mkdir(this.basePath, { recursive: true });
    const filePath = this.getFilePath(instanceId);
    await atomicWriteFile(filePath, JSON.stringify(messages, null, 2));
  }

  /**
   * Delete the pending messages file for an instance.
   */
  private async deleteFile(instanceId: string): Promise<void> {
    const filePath = this.getFilePath(instanceId);
    await fs.unlink(filePath).catch(() => {});
  }

  /**
   * Get the file path for an instance's pending messages.
   */
  private getFilePath(instanceId: string): string {
    // Sanitize instanceId to prevent path traversal
    const sanitized = instanceId.replace(/[^a-zA-Z0-9-]/g, '');
    return join(this.basePath, `${sanitized}.json`);
  }
}
