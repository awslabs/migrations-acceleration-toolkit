/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
/**
 * File-based UI actions queue shared between the MCP server process
 * and the tRPC server process. Each session has its own queue directory at
 * `matDataPath('chat', 'ui-actions', '<userKey>', '<sessionId>')` holding one
 * file per queued action.
 *
 * The MCP tool appends actions (keyed by sessionId); the tRPC invoke
 * subscription drains them while the agent response streams. One file per
 * action keeps the two processes from racing on a shared JSON document: an
 * enqueue never rewrites existing entries and a drain only removes the files
 * it has read.
 */
import fs from 'fs';
import path from 'path';
import { matDataPath, atomicWriteFileSync } from ':mat/common';
import { assertSafeSessionId } from './session-id.js';
import type { SessionRef } from './types.js';

const UI_ACTIONS_DIR = matDataPath('chat', 'ui-actions');

export interface LinkButtonAction {
  type: 'link_button';
  href: string;
  linkType: 'internal' | 'external';
  text: string;
}

export type UiAction = LinkButtonAction;

let sequence = 0;

function queueDir(session: SessionRef): string {
  assertSafeSessionId(session.userKey);
  assertSafeSessionId(session.sessionId);
  return path.join(UI_ACTIONS_DIR, session.userKey, session.sessionId);
}

/**
 * Append a UI action to the queue for a given session.
 * Called by the MCP server process.
 */
export function enqueueUiAction(session: SessionRef, action: UiAction): void {
  const dir = queueDir(session);
  fs.mkdirSync(dir, { recursive: true });
  // Timestamp + per-process counter keeps drain order stable and names unique
  // even when two actions are queued within the same millisecond.
  const name = `${Date.now().toString().padStart(15, '0')}-${(sequence++)
    .toString()
    .padStart(6, '0')}-${process.pid}.json`;
  atomicWriteFileSync(path.join(dir, name), JSON.stringify(action));
}

/**
 * Drain all pending UI actions for a given session, removing the files read.
 * Called by the tRPC server process while the agent stream is running.
 * Returns an empty array if no actions are pending.
 */
export function drainUiActions(session: SessionRef): UiAction[] {
  const dir = queueDir(session);
  let names: string[];
  try {
    names = fs.readdirSync(dir).filter((n) => n.endsWith('.json'));
  } catch {
    return [];
  }
  names.sort();
  const actions: UiAction[] = [];
  for (const name of names) {
    const file = path.join(dir, name);
    try {
      actions.push(JSON.parse(fs.readFileSync(file, 'utf-8')) as UiAction);
    } catch {
      // Unreadable or half-written entry: drop it rather than wedge the queue.
    }
    try {
      fs.unlinkSync(file);
    } catch {
      // Already removed by a concurrent drain.
    }
  }
  return actions;
}
