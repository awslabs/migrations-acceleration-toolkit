/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
/**
 * One-shot, tool-less model call that must answer with a JSON object matching
 * a Zod schema. Used for the assessment report's narrative prose, where the
 * numbers are computed in code and the model only writes sentences.
 */
import type { z } from 'zod';
import { describeEarlyStop, newBedrockModel } from './bedrock-agent.js';
import { loadSdk } from './sdk.js';

/** A single model call plus the structured-output round trip. */
const MAX_TURNS = 3;

export async function generateJson<T>(
  systemPrompt: string,
  userPrompt: string,
  schema: z.ZodType<T>,
  timeoutMs: number,
): Promise<T> {
  const { Agent } = await loadSdk();
  const agent = new Agent({
    model: await newBedrockModel(),
    systemPrompt,
    tools: [],
    structuredOutputSchema: schema,
    // Headless service: never echo the conversation to stdout.
    printer: false,
  });

  const result = await agent.invoke(userPrompt, {
    cancelSignal: AbortSignal.timeout(timeoutMs),
    limits: { turns: MAX_TURNS },
  });

  // The SDK collects structured output through a forced tool call, so a
  // successful run ends with stopReason `toolUse` and the validated object set.
  if (result.structuredOutput !== undefined) {
    return result.structuredOutput as T;
  }
  const stoppedEarly = describeEarlyStop(result, MAX_TURNS);
  if (stoppedEarly) {
    throw new Error(stoppedEarly);
  }
  throw new Error('The model returned no structured output');
}
