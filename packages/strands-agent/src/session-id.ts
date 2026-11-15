/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * Session ids are used as path segments under the MAT data directory
 * (session history, UI-action queue, Strands snapshots). Chat sessions are
 * UUIDs from the console; internal one-shot sessions are prefixed
 * `internal-`. Anything else — in particular path separators or `..` — is
 * rejected before it can reach the filesystem. The id also arrives as an MCP
 * tool argument chosen by the model, so this is a trust boundary.
 */
export const SAFE_SESSION_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/;

export function isSafeSessionId(sessionId: string): boolean {
  return SAFE_SESSION_ID.test(sessionId);
}

export function assertSafeSessionId(sessionId: string): void {
  if (!isSafeSessionId(sessionId)) {
    throw new Error('Invalid session id');
  }
}
