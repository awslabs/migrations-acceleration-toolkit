/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { t, publicProcedure } from './init.js';
import {
  InvokeInputSchema,
  InvokeOutputSchema,
  InvokeOutput,
  ChatSessionSchema,
  ListMessagesOutputSchema,
  ContentBlock,
} from './schema.js';
import { zAsyncIterable } from ':mat/common';
import { z } from 'zod';
import {
  readMessages,
  appendMessages,
  hasTitle,
  nameSession,
  listSessionDirs,
} from './sessions.js';
import { drainUiActions, UiAction } from './ui-actions.js';
import { chatUserKey } from './chat-user.js';
import type { ChatAgentBackend, SessionRef } from './types.js';

export const router = t.router;

/**
 * Convert a UI action to an InvokeOutput chunk and persist it in message history.
 */
function* yieldUiActions(
  session: SessionRef,
  actions: UiAction[],
): Generator<InvokeOutput> {
  for (const action of actions) {
    if (action.type === 'link_button') {
      const linkButton = {
        href: action.href,
        linkType: action.linkType as 'internal' | 'external',
        text: action.text,
      };

      yield { linkButton };

      appendMessages(session, {
        role: 'assistant',
        content: [{ linkButton }],
      });
    }
  }
}

/**
 * Convert an {@link InvokeOutput} chunk into a {@link ContentBlock} for
 * persistence in the message history.
 */
function outputToContentBlock(output: InvokeOutput): ContentBlock | null {
  if (output.message) {
    return { text: output.message };
  }
  if (output.toolUse) {
    return {
      toolUse: {
        toolUseId: output.toolUse.toolUseId,
        name: output.toolUse.name,
        input: output.toolUse.input,
      },
    };
  }
  if (output.toolResult) {
    return {
      toolResult: {
        toolUseId: output.toolResult.toolUseId,
        status: output.toolResult.status as 'success' | 'error',
        content: output.toolResult.content.map((c) => ({
          text: typeof c === 'string' ? c : JSON.stringify(c),
        })),
      },
    };
  }
  if (output.linkButton) {
    return { linkButton: output.linkButton };
  }
  return null;
}

/**
 * Build the chat agent tRPC router on top of a harness-specific
 * {@link ChatAgentBackend}. Every agent runtime exposes the same router shape,
 * so the frontend can talk to any of them through one `AppRouter` type.
 */
export const createAppRouter = (backend: ChatAgentBackend) =>
  router({
    healthcheck: publicProcedure.query(() => {
      return { status: 'ok' };
    }),

    invoke: publicProcedure
      .input(InvokeInputSchema)
      .output(
        zAsyncIterable({
          yield: InvokeOutputSchema,
          tracked: false,
        }),
      )
      .subscription(async function* ({ input, ctx }) {
        const { message, sessionId, metadata } = input;
        const session: SessionRef = {
          userKey: chatUserKey(ctx.authenticatedUser),
          sessionId,
        };

        console.log('Received streaming invocation request:', {
          message,
          sessionId,
          metadata,
          timestamp: new Date().toISOString(),
        });

        // Build the metadata-enriched message to send to the agent session
        const metadataParts: string[] = [];
        metadataParts.push(`Current Time: ${new Date().toISOString()}`);
        metadataParts.push(`Chat Session ID: ${sessionId}`);
        if (metadata?.currentUrl) {
          metadataParts.push(`Current URL: ${metadata.currentUrl}`);
        }
        const prompt = `Please assist the user with their query below. Always use tools to gather context for informed responses. Delegate to other agents via tools if relevant to the context and user request. Format your response using GitHub-flavored Markdown.`;
        const messageWithMetadata = `<metadata>${metadataParts.join('\n')}</metadata>\n<instructions>${prompt}</instructions>\n<user-query>${message}</user-query>`;

        const isFirstMessage = readMessages(session).length === 0;

        appendMessages(session, {
          role: 'user',
          content: [{ text: message }],
        });

        if (isFirstMessage && !hasTitle(session)) {
          nameSession(backend, session, message);
        }

        // The backend yields structured InvokeOutput chunks directly.
        const stream = await backend.invokeStream(messageWithMetadata, session);

        /**
         * Content blocks accumulated for the current assistant message.
         * We persist a single assistant message that may contain multiple
         * content blocks (text, toolUse, toolResult) rather than one
         * message per block, keeping the history compact.
         */
        let contentBlocks: ContentBlock[] = [];

        /**
         * Persist accumulated content blocks as an assistant message and
         * reset the accumulator.
         */
        const persistBlocks = () => {
          if (contentBlocks.length > 0) {
            appendMessages(session, {
              role: 'assistant',
              content: [...contentBlocks],
            });
            contentBlocks = [];
          }
        };

        for await (const output of stream) {
          yield output;

          const block = outputToContentBlock(output);
          if (block) {
            // Streamed text arrives as many small deltas (token-level with the
            // Strands); merge consecutive text blocks so the persisted
            // history holds one text block per run of prose.
            const last = contentBlocks[contentBlocks.length - 1];
            if (block.text != null && last?.text != null && !last.toolUse) {
              last.text += block.text;
            } else {
              contentBlocks.push(block);
            }
          }

          // Check for queued UI actions after each chunk. If any are found,
          // persist current blocks, yield the UI actions (which persist
          // themselves), then continue.
          const uiActions = drainUiActions(session);
          if (uiActions.length > 0) {
            persistBlocks();
            yield* yieldUiActions(session, uiActions);
          }
        }

        // Persist any remaining content blocks
        persistBlocks();

        // Final drain for any UI actions queued during the last chunk
        yield* yieldUiActions(session, drainUiActions(session));
      }),

    chat: router({
      listSessions: publicProcedure
        .input(z.object({ cursor: z.string().optional() }))
        .output(
          z.object({
            sessions: z.array(ChatSessionSchema),
            cursor: z.string().optional(),
          }),
        )
        .query(async ({ ctx }) => {
          const userKey = chatUserKey(ctx.authenticatedUser);
          return { sessions: listSessionDirs(userKey) };
        }),

      listMessages: publicProcedure
        .input(z.object({ sessionId: z.string() }))
        .output(ListMessagesOutputSchema)
        .query(async ({ input, ctx }) => {
          const session: SessionRef = {
            userKey: chatUserKey(ctx.authenticatedUser),
            sessionId: input.sessionId,
          };
          return { messages: readMessages(session) };
        }),
    }),
  });

export type AppRouter = ReturnType<typeof createAppRouter>;
