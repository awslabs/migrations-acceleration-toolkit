/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { enqueueUiAction } from './ui-actions.js';
import { SAFE_SESSION_ID } from './session-id.js';

/** `userKey` is the chat user the agent is serving; see `CHAT_USER_HEADER`. */
export const createMcpServer = (userKey: string) => {
  const server = new McpServer({
    name: 'chat-agent-mcp-local',
    description:
      'A set of tools for helping the user to perform actions in the user interface.',
    version: '1.0.0',
  });

  server.tool(
    'send_link_button',
    'Send a clickable link button to the user in the chat UI. Use this tool when you want to provide the user with a navigable link. You MUST pass the Chat Session ID from the metadata.',
    {
      sessionId: z
        .string()
        .regex(
          SAFE_SESSION_ID,
          'sessionId must be the Chat Session ID from the metadata',
        )
        .describe(
          'The Chat Session ID from the conversation metadata. This is required to route the link button to the correct chat session.',
        ),
      href: z
        .string()
        .describe(
          'The URL or path for the link. For internal links, use a relative path (e.g. "/workflows/123"). For external links, use a full URL (e.g. "https://docs.aws.amazon.com").',
        ),
      type: z
        .enum(['internal', 'external'])
        .describe(
          'Whether the link is internal (navigates within the MAT app) or external (opens in a new browser tab).',
        ),
      text: z
        .string()
        .describe(
          'The display text for the link button (e.g. "View Workflow", "Open Documentation").',
        ),
    },
    async ({ sessionId, href, type, text }) => {
      enqueueUiAction(
        { userKey, sessionId },
        {
          type: 'link_button',
          href,
          linkType: type,
          text,
        },
      );

      return {
        content: [
          {
            type: 'text' as const,
            text: `Link button queued for session ${sessionId}: "${text}" → ${href} (${type}). It has been displayed to the user in the chat UI.`,
          },
        ],
      };
    },
  );

  return server;
};
