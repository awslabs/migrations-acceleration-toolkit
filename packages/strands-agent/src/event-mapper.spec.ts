/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { describe, it, expect } from 'vitest';
import {
  ContentBlockEvent,
  JsonBlock,
  ModelContentBlockDeltaEvent,
  ModelContentBlockStartEvent,
  ModelStreamUpdateEvent,
  TextBlock,
  ToolResultBlock,
  ToolResultEvent,
  ToolUseBlock,
  type AgentStreamEvent,
  type InvocationState,
  type LocalAgent,
} from '@strands-agents/sdk';
import { formatToolName, mapAgentEvent } from './event-mapper.js';

const SERVERS = ['mat-platform', 'mat-chat-local', 'mat'];

// The mapper never touches the agent or the invocation state; the events only
// need them to be constructed.
const agent = {} as LocalAgent;
const invocationState = {} as InvocationState;

describe('formatToolName', () => {
  it('renders prefixed MCP tool names as server/tool', () => {
    expect(formatToolName('mat-platform_listEngines', SERVERS)).toBe(
      'mat-platform/listEngines',
    );
    expect(formatToolName('mat-chat-local_send_link_button', SERVERS)).toBe(
      'mat-chat-local/send_link_button',
    );
  });

  it('prefers the longest matching server name', () => {
    expect(
      formatToolName('mat-platform_listEngines', ['mat', 'mat-platform']),
    ).toBe('mat-platform/listEngines');
  });

  it('passes names without a known prefix through', () => {
    expect(formatToolName('Bash', SERVERS)).toBe('Bash');
    expect(formatToolName('mat-platform_', SERVERS)).toBe('mat-platform_');
  });
});

describe('mapAgentEvent', () => {
  it('maps text deltas to streamed message chunks', () => {
    const event = new ModelStreamUpdateEvent({
      agent,
      invocationState,
      event: new ModelContentBlockDeltaEvent({
        type: 'modelContentBlockDeltaEvent',
        contentBlockIndex: 0,
        delta: { type: 'textDelta', text: 'Hello there' },
      }),
    });

    expect(mapAgentEvent(event, SERVERS)).toEqual([{ message: 'Hello there' }]);
  });

  it('ignores reasoning deltas, tool input deltas and other model events', () => {
    const reasoning = new ModelStreamUpdateEvent({
      agent,
      invocationState,
      event: new ModelContentBlockDeltaEvent({
        type: 'modelContentBlockDeltaEvent',
        delta: { type: 'reasoningContentDelta', text: 'hmm' },
      }),
    });
    const toolInput = new ModelStreamUpdateEvent({
      agent,
      invocationState,
      event: new ModelContentBlockDeltaEvent({
        type: 'modelContentBlockDeltaEvent',
        delta: { type: 'toolUseInputDelta', input: '{"limit"' },
      }),
    });
    const start = new ModelStreamUpdateEvent({
      agent,
      invocationState,
      event: new ModelContentBlockStartEvent({
        type: 'modelContentBlockStartEvent',
        start: { type: 'toolUseStart', name: 'x', toolUseId: 't' },
      }),
    });

    expect(mapAgentEvent(reasoning, SERVERS)).toEqual([]);
    expect(mapAgentEvent(toolInput, SERVERS)).toEqual([]);
    expect(mapAgentEvent(start, SERVERS)).toEqual([]);
  });

  it('maps completed tool use blocks to toolUse chunks', () => {
    const event = new ContentBlockEvent({
      agent,
      invocationState,
      contentBlock: new ToolUseBlock({
        toolUseId: 'toolu_1',
        name: 'mat-platform_listEngines',
        input: { limit: 10 },
      }),
    });

    expect(mapAgentEvent(event, SERVERS)).toEqual([
      {
        toolUse: {
          toolUseId: 'toolu_1',
          name: 'mat-platform/listEngines',
          input: { limit: 10 },
        },
      },
    ]);
  });

  it('skips completed text blocks (their text was already streamed)', () => {
    const event = new ContentBlockEvent({
      agent,
      invocationState,
      contentBlock: new TextBlock('Let me check.'),
    });

    expect(mapAgentEvent(event, SERVERS)).toEqual([]);
  });

  it('maps a successful tool result to a success toolResult', () => {
    const event = new ToolResultEvent({
      agent,
      invocationState,
      result: new ToolResultBlock({
        toolUseId: 'toolu_1',
        status: 'success',
        content: [new TextBlock('done')],
      }),
    });

    expect(mapAgentEvent(event, SERVERS)).toEqual([
      {
        toolResult: {
          toolUseId: 'toolu_1',
          status: 'success',
          content: [{ text: 'done' }],
        },
      },
    ]);
  });

  it('maps an errored tool result and stringifies JSON content', () => {
    const event = new ToolResultEvent({
      agent,
      invocationState,
      result: new ToolResultBlock({
        toolUseId: 'toolu_1',
        status: 'error',
        content: [
          new JsonBlock({ json: { engines: [] } }),
          new TextBlock('boom'),
        ],
      }),
    });

    const [out] = mapAgentEvent(event, SERVERS);
    expect(out.toolResult?.status).toBe('error');
    expect(out.toolResult?.content).toEqual([
      { text: JSON.stringify({ engines: [] }) },
      { text: 'boom' },
    ]);
  });

  it('ignores lifecycle events', () => {
    const lifecycle = {
      type: 'beforeInvocationEvent',
    } as unknown as AgentStreamEvent;

    expect(mapAgentEvent(lifecycle, SERVERS)).toEqual([]);
  });
});
