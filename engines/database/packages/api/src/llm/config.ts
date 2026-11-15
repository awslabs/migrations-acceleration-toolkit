/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
/**
 * Which Bedrock model the engine's AI features (report prose, IaC refinement)
 * call. The platform forwards its own `MAT_CHAT_MODEL` to every engine
 * container, so the engine runs on the same model as the MAT chat agent.
 * Credentials come from the usual AWS chain (env vars locally, the instance
 * role on AWS).
 */

/** Same default as the platform's strands chat agent. */
export const DEFAULT_CHAT_MODEL =
  'global.anthropic.claude-sonnet-4-5-20250929-v1:0';

export function chatModelId(): string {
  return process.env.MAT_CHAT_MODEL || DEFAULT_CHAT_MODEL;
}

export function bedrockRegion(): string | undefined {
  return process.env.AWS_REGION || undefined;
}
