/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
/**
 * Translation of Strands agent stream events into MAT {@link InvokeOutput}
 * chunks — the Strands counterpart of the kiro ACP `mapSessionUpdate`.
 *
 * `agent.stream()` yields, among others:
 * - `modelStreamUpdateEvent` — raw model streaming events; text deltas become
 *                              streamed `message` chunks.
 * - `contentBlockEvent`      — completed content blocks; `toolUseBlock`s become
 *                              `toolUse` chunks (text was already streamed).
 * - `toolResultEvent`        — the result of a tool call fed back to the model;
 *                              becomes a `toolResult` chunk.
 * Reasoning blocks, lifecycle hooks and the final result are not rendered.
 */
import type {
  AgentStreamEvent,
  ToolResultBlock,
  ToolResultContent,
} from '@strands-agents/sdk';
import type { InvokeOutput } from './schema.js';

/**
 * Render a tool name for the chat surface. Every MCP client is registered with
 * its server name as the tool prefix (`<server>_<tool>`, see `agent.ts`), so
 * `mat-platform_listEngines` becomes `mat-platform/listEngines`. Names that do
 * not start with a known server prefix pass through unchanged.
 */
export function formatToolName(name: string, serverNames: string[]): string {
  // Longest prefix first, so a server named `mat` cannot shadow `mat-platform`.
  const byLength = [...serverNames].sort((a, b) => b.length - a.length);
  for (const server of byLength) {
    const prefix = `${server}_`;
    if (name.startsWith(prefix) && name.length > prefix.length) {
      return `${server}/${name.slice(prefix.length)}`;
    }
  }
  return name;
}

type ToolResultText = { text: string }[];

/**
 * Flatten tool result content to the text parts the chat UI renders. JSON
 * results are stringified; media blocks are not rendered.
 */
function toolResultText(content: ToolResultContent[]): ToolResultText {
  const parts: ToolResultText = [];
  for (const block of content) {
    if (block.type === 'textBlock' && block.text) {
      parts.push({ text: block.text });
    } else if (block.type === 'jsonBlock') {
      parts.push({ text: JSON.stringify(block.json) });
    }
  }
  return parts;
}

function toolResultOutput(result: ToolResultBlock): InvokeOutput {
  return {
    toolResult: {
      toolUseId: result.toolUseId,
      status: result.status,
      content: toolResultText(result.content),
    },
  };
}

/**
 * Translate one agent stream event into zero or more {@link InvokeOutput}
 * chunks. `serverNames` are the MCP server names used as tool prefixes.
 */
export function mapAgentEvent(
  event: AgentStreamEvent,
  serverNames: string[],
): InvokeOutput[] {
  switch (event.type) {
    case 'modelStreamUpdateEvent': {
      const modelEvent = event.event;
      if (
        modelEvent.type === 'modelContentBlockDeltaEvent' &&
        modelEvent.delta.type === 'textDelta' &&
        modelEvent.delta.text
      ) {
        return [{ message: modelEvent.delta.text }];
      }
      return [];
    }

    case 'contentBlockEvent': {
      const block = event.contentBlock;
      if (block.type !== 'toolUseBlock') {
        return [];
      }
      const input =
        block.input && typeof block.input === 'object'
          ? (block.input as Record<string, unknown>)
          : {};
      return [
        {
          toolUse: {
            toolUseId: block.toolUseId,
            name: formatToolName(block.name, serverNames),
            input,
          },
        },
      ];
    }

    case 'toolResultEvent':
      return [toolResultOutput(event.result)];

    default:
      return [];
  }
}
