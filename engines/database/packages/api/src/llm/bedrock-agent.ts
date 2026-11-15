/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
/**
 * Shared pieces for the engine's Strands agents: a Bedrock model built from
 * the engine configuration and the translation of an early stop into an error.
 */
import type { AgentResult, BedrockModel } from '@strands-agents/sdk';
import { bedrockRegion, chatModelId } from './config.js';
import { loadSdk } from './sdk.js';

export async function newBedrockModel(): Promise<BedrockModel> {
  const { BedrockModel } = await loadSdk();
  const region = bedrockRegion();
  return new BedrockModel({
    modelId: chatModelId(),
    ...(region && { region }),
  });
}

/**
 * Why an agent run ended before the model finished on its own, or `undefined`
 * when the run completed normally. `endTurn` is the normal end; `toolUse` only
 * appears mid-loop and never on a returned result.
 */
export function describeEarlyStop(
  result: AgentResult,
  maxTurns: number,
): string | undefined {
  switch (result.stopReason) {
    case 'endTurn':
    case 'stopSequence':
      return undefined;
    case 'cancelled':
      return 'The model call was cancelled because it exceeded the time limit';
    case 'limitTurns':
      return `The agent stopped after reaching the limit of ${maxTurns} tool-use turns`;
    case 'maxTokens':
    case 'limitOutputTokens':
    case 'limitTotalTokens':
      return 'The model stopped because it hit its output token limit';
    case 'contentFiltered':
    case 'guardrailIntervened':
    case 'refusal':
      return 'The response was blocked by a content filter';
    case 'modelContextWindowExceeded':
      return 'The conversation no longer fits in the model context window';
    default:
      return `The agent stopped unexpectedly (${result.stopReason})`;
  }
}
