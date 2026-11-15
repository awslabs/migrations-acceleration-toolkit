/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { useMemo } from 'react';
import { useKiroAgentClient } from './useKiroAgent';
import type {
  ChatAgentAdapter,
  InvokeSubscription,
  InvokeMetadata,
} from './ChatAgentAdapter';

/**
 * Kiro agent adapter — wraps the kiro agent tRPC client
 * into the common ChatAgentAdapter interface.
 */
export function useKiroAdapter(): ChatAgentAdapter {
  const kiro = useKiroAgentClient();

  return useMemo(
    (): ChatAgentAdapter => ({
      listSessions: async (cursor) => {
        const result = await kiro.chat.listSessions.query({ cursor });
        return {
          sessions: result.sessions.map((s) => ({
            sessionId: s.sessionId,
            title: s.title,
            createdAt: s.createdAt,
            updatedAt: s.updatedAt,
          })),
          cursor: result.cursor,
        };
      },

      listMessages: async (sessionId) => {
        const result = await kiro.chat.listMessages.query({ sessionId });
        return {
          messages: result.messages.map((m) => ({
            role: m.role as 'user' | 'assistant',
            content: m.content.map((c) => ({
              text: c.text ?? undefined,
              linkButton: c.linkButton ?? undefined,
            })),
          })),
        };
      },

      invoke: (message, sessionId, callbacks, metadata?: InvokeMetadata) => {
        const subscription = kiro.invoke.subscribe(
          { message, sessionId, metadata },
          {
            onData: (data) => {
              callbacks.onChunk({
                message: data.message,
                toolUse: data.toolUse
                  ? {
                      toolUseId: data.toolUse.toolUseId,
                      name: data.toolUse.name,
                      input: data.toolUse.input,
                    }
                  : null,
                toolResult: data.toolResult
                  ? {
                      toolUseId: data.toolResult.toolUseId,
                      status: data.toolResult.status,
                      content: data.toolResult.content,
                    }
                  : null,
                linkButton: data.linkButton
                  ? {
                      href: data.linkButton.href,
                      linkType: data.linkButton.linkType,
                      text: data.linkButton.text,
                    }
                  : null,
              });
            },
            onComplete: () => {
              callbacks.onComplete();
            },
            onError: (error) => {
              callbacks.onError(
                error instanceof Error ? error : new Error(String(error)),
              );
            },
          },
        );

        return {
          unsubscribe: subscription.unsubscribe,
        } satisfies InvokeSubscription;
      },
    }),
    [kiro],
  );
}
