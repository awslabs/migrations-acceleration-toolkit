/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { useState, useCallback, useEffect, useRef, useMemo } from 'react';
import { InfiniteData, useInfiniteQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import ChatDrawer from '../ChatDrawer';
import InfiniteQuerySelect from '../form/InfiniteQuerySelect';
import Button from '@cloudscape-design/components/button';
import SpaceBetween from '@cloudscape-design/components/space-between';
import { Header } from '@cloudscape-design/components';
import { useChatAdapter } from '../../hooks/useChatAdapter';
import type {
  InvokeSubscription,
  ListSessionsResult,
} from '../../hooks/ChatAgentAdapter';
import type { ChatMessage } from '../ChatConversation';

/**
 * AgentChatDrawer component that integrates with the Kiro chat agent backend.
 * Handles message sending, streaming responses, and displays the conversation in a drawer.
 */
export default function AgentChatDrawer() {
  const adapter = useChatAdapter();
  const { t } = useTranslation('help');
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [loading, setLoading] = useState(false);
  const subscriptionRef = useRef<InvokeSubscription | null>(null);
  const initializedRef = useRef(false);

  const [sessionId, setSessionId] = useState<string>(() => crypto.randomUUID());

  const listSessions = useInfiniteQuery<
    ListSessionsResult,
    Error,
    InfiniteData<ListSessionsResult, string | null>,
    string[],
    string | null
  >({
    queryKey: ['chatAdapter', 'listSessions'],
    queryFn: async ({ pageParam }) => {
      return adapter.listSessions(pageParam ?? undefined);
    },
    initialPageParam: null,
    getNextPageParam: (lastPage) => lastPage.cursor ?? null,
  });

  // On mount, auto-select the first session
  useEffect(() => {
    if (initializedRef.current) return;
    const firstSession = listSessions.data?.pages?.[0]?.sessions?.[0];
    if (firstSession) {
      setSessionId(firstSession.sessionId);
      initializedRef.current = true;
    }
  }, [listSessions.data]);

  // Load messages when sessionId changes
  useEffect(() => {
    adapter
      .listMessages(sessionId)
      .then((result) => {
        setMessages(result.messages);
      })
      .catch(console.error);
  }, [adapter, sessionId]);

  // Cleanup subscription on unmount
  useEffect(() => {
    return () => {
      subscriptionRef.current?.unsubscribe();
    };
  }, []);

  const handleSendMessage = useCallback(
    (text: string) => {
      const userMessage: ChatMessage = {
        role: 'user',
        content: [{ text }],
      };
      const pendingAssistantMessage: ChatMessage = {
        role: 'assistant',
        content: [],
      };
      setMessages((prev) => [...prev, userMessage, pendingAssistantMessage]);
      setLoading(true);

      // Pass page metadata so the agent knows what the user is looking at
      const metadata = { currentUrl: window.location.href };

      let accumulatedText = '';
      let currentTextMessageIndex: number | null = null;

      const subscription = adapter.invoke(
        text,
        sessionId,
        {
          onChunk: (chunk) => {
            if (chunk.message) {
              accumulatedText += chunk.message;

              setMessages((prev) => {
                const updated = [...prev];

                if (currentTextMessageIndex === null) {
                  const lastIdx = updated.length - 1;
                  if (
                    lastIdx >= 0 &&
                    updated[lastIdx].role === 'assistant' &&
                    updated[lastIdx].content.length === 0
                  ) {
                    currentTextMessageIndex = lastIdx;
                  }
                }

                if (
                  currentTextMessageIndex !== null &&
                  currentTextMessageIndex < updated.length
                ) {
                  updated[currentTextMessageIndex] = {
                    ...updated[currentTextMessageIndex],
                    content: [{ text: accumulatedText }],
                  };
                } else {
                  const assistantMessage: ChatMessage = {
                    role: 'assistant',
                    content: [{ text: accumulatedText }],
                  };
                  updated.push(assistantMessage);
                  currentTextMessageIndex = updated.length - 1;
                }

                return updated;
              });
            }

            if (chunk.toolUse) {
              accumulatedText = '';
              currentTextMessageIndex = null;

              const toolMessage: ChatMessage = {
                role: 'assistant',
                content: [
                  {
                    toolUse: {
                      toolUseId: chunk.toolUse.toolUseId,
                      name: chunk.toolUse.name,
                      input: chunk.toolUse.input,
                    },
                  },
                ],
              };
              setMessages((prev) => [...prev, toolMessage]);
            }

            if (chunk.toolResult) {
              accumulatedText = '';
              currentTextMessageIndex = null;

              const toolResultMessage: ChatMessage = {
                role: 'assistant',
                content: [
                  {
                    toolResult: {
                      toolUseId: chunk.toolResult.toolUseId,
                      status: chunk.toolResult.status as 'success' | 'error',
                      content: chunk.toolResult.content,
                    },
                  },
                ],
              };
              setMessages((prev) => [...prev, toolResultMessage]);
            }

            if (chunk.linkButton) {
              // Reset text accumulation — link buttons are separate content
              accumulatedText = '';
              currentTextMessageIndex = null;

              const linkButtonMessage: ChatMessage = {
                role: 'assistant',
                content: [
                  {
                    linkButton: {
                      href: chunk.linkButton.href,
                      linkType: chunk.linkButton.linkType,
                      text: chunk.linkButton.text,
                    },
                  },
                ],
              };
              setMessages((prev) => [...prev, linkButtonMessage]);
            }
          },
          onComplete: () => {
            setLoading(false);
            subscriptionRef.current = null;
            listSessions.refetch();
          },
          onError: (error) => {
            console.error('Error from agent:', error);
            setMessages((prev: ChatMessage[]) => [
              ...prev,
              {
                role: 'assistant' as const,
                content: [
                  {
                    text: t('agentChat.errorMessage'),
                  },
                ],
              },
            ]);
            setLoading(false);
            subscriptionRef.current = null;
          },
        },
        metadata,
      );

      subscriptionRef.current = subscription;
    },
    [adapter, sessionId, listSessions, t],
  );

  const handleNewChat = useCallback(() => {
    subscriptionRef.current?.unsubscribe();
    subscriptionRef.current = null;
    const newSessionId = crypto.randomUUID();
    setSessionId(newSessionId);
    setMessages([]);
  }, []);

  const [selectedOption, setSelectedOption] = useState<{
    label?: string;
    value?: string;
  } | null>(null);

  useEffect(() => {
    if (sessionId) {
      const session = listSessions.data?.pages
        ?.flatMap((page) => page.sessions)
        ?.find((s) => s.sessionId === sessionId);

      const label = session?.title || t('agentChat.newChat');
      setSelectedOption({ label, value: sessionId });
    }
  }, [sessionId, listSessions.data, t]);

  const handleSessionChange = useCallback(
    (option: { label?: string; value?: string } | null) => {
      if (option?.value && option.value !== sessionId) {
        subscriptionRef.current?.unsubscribe();
        subscriptionRef.current = null;
        setSessionId(option.value);
        setSelectedOption(option);
        setMessages([]);
      }
    },
    [sessionId],
  );

  const sessionSelector = useMemo(
    () => (
      <SpaceBetween direction="horizontal" size="xs">
        <InfiniteQuerySelect
          query={listSessions}
          itemsKey="sessions"
          toOption={(session) => ({
            label: session.title || t('agentChat.newChat'),
            value: session.sessionId,
            description: t('agentChat.lastUpdated', {
              date: new Date(session.updatedAt).toLocaleString(),
            }),
          })}
          selectedOption={selectedOption}
          onChange={({ detail }) => handleSessionChange(detail.selectedOption)}
          placeholder={t('agentChat.selectChat')}
          filteringType="auto"
        />
        <Button onClick={handleNewChat} iconName="add-plus" />
        <div style={{ width: '1rem' }}></div>
      </SpaceBetween>
    ),
    [listSessions, selectedOption, handleSessionChange, handleNewChat, t],
  );

  return (
    <ChatDrawer
      messages={messages}
      loading={loading}
      onSendMessage={handleSendMessage}
      placeholder={t('agentChat.inputPlaceholder')}
      header={
        <Header variant="h2" actions={sessionSelector}>
          {t('agentChat.title')}
        </Header>
      }
    />
  );
}
