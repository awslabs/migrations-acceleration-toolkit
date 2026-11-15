/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
/**
 * File-based UI actions queue shared between the MCP server process
 * and the tRPC server process. Each session has its own queue file
 * stored at `matDataPath('chat', 'ui-actions', '<sessionId>.json')`.
 *
 * The MCP tool appends actions (keyed by sessionId); the tRPC invoke
 * subscription drains them after the agent response stream completes.
 */
import fs from 'fs';
import path from 'path';
import { matDataPath, atomicWriteFileSync } from ':mat/common';

const UI_ACTIONS_DIR = matDataPath('chat', 'ui-actions');

export interface LinkButtonAction {
  type: 'link_button';
  href: string;
  linkType: 'internal' | 'external';
  text: string;
}

export type UiAction = LinkButtonAction;

function queueFilePath(sessionId: string): string {
  return path.join(UI_ACTIONS_DIR, `${sessionId}.json`);
}

function ensureDir(): void {
  if (!fs.existsSync(UI_ACTIONS_DIR)) {
    fs.mkdirSync(UI_ACTIONS_DIR, { recursive: true });
  }
}

/**
 * Append a UI action to the queue for a given session.
 * Called by the MCP server process.
 */
export function enqueueUiAction(sessionId: string, action: UiAction): void {
  ensureDir();
  const filePath = queueFilePath(sessionId);
  let existing: UiAction[] = [];
  try {
    if (fs.existsSync(filePath)) {
      existing = JSON.parse(fs.readFileSync(filePath, 'utf-8'));
    }
  } catch {
    existing = [];
  }
  existing.push(action);
  atomicWriteFileSync(filePath, JSON.stringify(existing, null, 2));
}

/**
 * Drain all pending UI actions for a given session, removing the queue file.
 * Called by the tRPC server process after the agent stream completes.
 * Returns an empty array if no actions are pending.
 */
export function drainUiActions(sessionId: string): UiAction[] {
  const filePath = queueFilePath(sessionId);
  if (!fs.existsSync(filePath)) {
    return [];
  }
  try {
    const actions: UiAction[] = JSON.parse(fs.readFileSync(filePath, 'utf-8'));
    fs.unlinkSync(filePath);
    return actions;
  } catch {
    try {
      fs.unlinkSync(filePath);
    } catch {
      // ignore
    }
    return [];
  }
}
