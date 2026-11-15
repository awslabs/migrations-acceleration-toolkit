/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { describe, it, expect } from 'vitest';
import type { AgentResult } from '@strands-agents/sdk';
import { describeStopReason, toMcpClients } from './agent.js';

describe('toMcpClients', () => {
  it('builds one client per HTTP registry entry, prefixed with the server name', () => {
    const clients = toMcpClients({
      'mat-platform': {
        url: 'http://localhost:8000/mcp',
        headers: { 'x-amzn-oidc-accesstoken': 'tok' },
      },
      'mat-chat-local': { url: 'http://localhost:8088/mcp' },
    });

    expect(clients.map((entry) => entry.name)).toEqual([
      'mat-platform',
      'mat-chat-local',
    ]);
    expect(clients[0].client.connectionState).toBe('disconnected');
    expect(clients[0].client.continueOnError).toBe(true);
  });

  it('sanitizes server names to the characters Bedrock allows in tool names', () => {
    const clients = toMcpClients({
      'sha256:abc/def': { url: 'http://localhost:9000/mcp' },
    });

    expect(clients.map((entry) => entry.name)).toEqual(['sha256-abc-def']);
  });

  it('skips entries without a url', () => {
    const clients = toMcpClients({
      local: { command: 'node', args: ['mcp.js'] },
      empty: {},
    });

    expect(clients).toEqual([]);
  });
});

describe('describeStopReason', () => {
  const resultWith = (stopReason: string) =>
    ({ stopReason }) as unknown as AgentResult;

  it('reports the turn limit', () => {
    expect(describeStopReason(resultWith('limitTurns'))).toMatch(
      /limit of \d+ tool-use turns/,
    );
  });

  it('reports a content filter stop', () => {
    expect(describeStopReason(resultWith('guardrailIntervened'))).toBe(
      'The response was blocked by a content filter',
    );
  });

  it('treats a normal end of turn as success', () => {
    expect(describeStopReason(resultWith('endTurn'))).toBeUndefined();
  });
});
