/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
/**
 * Runtime configuration of the Strands chat agent (BYO LLM on Amazon Bedrock).
 *
 * All values come from environment variables so the same image can be pointed
 * at a different Bedrock model / region per deployment:
 *
 * - `MAT_CHAT_MODEL` — Bedrock model / inference-profile id (e.g.
 *   `global.anthropic.claude-sonnet-4-5-20250929-v1:0`).
 * - `AWS_REGION` — Bedrock region. Credentials come from the usual AWS chain
 *   (env, instance role).
 * - `MAT_CHAT_MAX_TURNS` — safety cap on agentic tool-use turns per prompt.
 */
import { matDataPath } from ':mat/common';

/** Default parity with the kiro profile's `claude-sonnet-4.5`. */
export const DEFAULT_CHAT_MODEL =
  'global.anthropic.claude-sonnet-4-5-20250929-v1:0';

export const CHAT_MODEL: string =
  process.env.MAT_CHAT_MODEL || DEFAULT_CHAT_MODEL;

export const MAX_TURNS: number = (() => {
  const raw = Number(process.env.MAT_CHAT_MAX_TURNS);
  return Number.isInteger(raw) && raw > 0 ? raw : 50;
})();

/**
 * Where Strands keeps the conversation snapshots of each chat session. Kept
 * under the MAT data directory so conversations survive container restarts
 * and can be resumed.
 */
export const STRANDS_SESSION_DIR: string = matDataPath('chat', 'strands');
