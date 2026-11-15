/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { describe, it, expect } from 'vitest';
import { mapSessionUpdate } from './acp-client.js';
import type { SessionNotification } from '@agentclientprotocol/sdk';

type Update = SessionNotification['update'];

describe('mapSessionUpdate', () => {
  it('maps a text agent_message_chunk to a message output', () => {
    const update = {
      sessionUpdate: 'agent_message_chunk',
      content: { type: 'text', text: 'Hello there' },
    } as Update;

    expect(mapSessionUpdate(update)).toEqual({ message: 'Hello there' });
  });

  it('ignores non-text agent_message_chunk content', () => {
    const update = {
      sessionUpdate: 'agent_message_chunk',
      content: { type: 'image', data: 'base64', mimeType: 'image/png' },
    } as Update;

    expect(mapSessionUpdate(update)).toBeNull();
  });

  it('maps a tool_call to a toolUse, preferring the Kiro tool name', () => {
    const update = {
      sessionUpdate: 'tool_call',
      toolCallId: 'tool-1',
      title: 'Reading note.txt:1',
      kind: 'read',
      rawInput: { path: 'note.txt' },
      _meta: { kiro: { toolName: 'read' } },
    } as Update;

    expect(mapSessionUpdate(update)).toEqual({
      toolUse: {
        toolUseId: 'tool-1',
        name: 'read',
        input: { path: 'note.txt' },
      },
    });
  });

  it('falls back to the title when no Kiro tool name is present', () => {
    const update = {
      sessionUpdate: 'tool_call',
      toolCallId: 'tool-2',
      title: 'Searching files',
      rawInput: {},
    } as Update;

    const result = mapSessionUpdate(update);
    expect(result?.toolUse?.name).toBe('Searching files');
    expect(result?.toolUse?.input).toEqual({});
  });

  it('maps a completed tool_call_update to a success toolResult', () => {
    const update = {
      sessionUpdate: 'tool_call_update',
      toolCallId: 'tool-1',
      status: 'completed',
      content: [{ type: 'content', content: { type: 'text', text: 'done' } }],
    } as Update;

    expect(mapSessionUpdate(update)).toEqual({
      toolResult: {
        toolUseId: 'tool-1',
        status: 'success',
        content: [{ text: 'done' }],
      },
    });
  });

  it('maps a failed tool_call_update to an error toolResult', () => {
    const update = {
      sessionUpdate: 'tool_call_update',
      toolCallId: 'tool-1',
      status: 'failed',
      rawOutput: { error: 'boom' },
    } as Update;

    const result = mapSessionUpdate(update);
    expect(result?.toolResult?.status).toBe('error');
    expect(result?.toolResult?.content).toEqual([
      { text: JSON.stringify({ error: 'boom' }) },
    ]);
  });

  it('ignores non-terminal tool_call_update statuses', () => {
    const update = {
      sessionUpdate: 'tool_call_update',
      toolCallId: 'tool-1',
      status: 'in_progress',
    } as Update;

    expect(mapSessionUpdate(update)).toBeNull();
  });

  it('ignores thoughts, plans, and other non-rendered updates', () => {
    expect(
      mapSessionUpdate({
        sessionUpdate: 'agent_thought_chunk',
        content: { type: 'text', text: 'thinking' },
      } as Update),
    ).toBeNull();

    expect(
      mapSessionUpdate({
        sessionUpdate: 'plan',
        entries: [],
      } as unknown as Update),
    ).toBeNull();
  });
});
