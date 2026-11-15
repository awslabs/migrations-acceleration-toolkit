/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { useCallback, useEffect, useRef, useState, ReactNode } from 'react';
import Button from '@cloudscape-design/components/button';
import Textarea from '@cloudscape-design/components/textarea';
import Container from '@cloudscape-design/components/container';
import ChatConversation, { type ChatMessage } from '../ChatConversation';

interface ChatDrawerProps {
  messages: ChatMessage[];
  loading?: boolean;
  onSendMessage?: (message: string) => void;
  disabled?: boolean;
  placeholder?: string;
  header?: ReactNode;
}

/**
 * ChatDrawer component that wraps chat functionality in a Container.
 */
export default function ChatDrawer({
  messages = [],
  loading = false,
  onSendMessage = () => {},
  disabled = false,
  placeholder = 'Enter your message...',
  header,
}: ChatDrawerProps) {
  const [inputValue, setInputValue] = useState('');
  const scrollContainerRef = useRef<HTMLDivElement>(null);

  const scrollToBottom = useCallback(() => {
    if (scrollContainerRef.current) {
      scrollContainerRef.current.scrollTop =
        scrollContainerRef.current.scrollHeight;
    }
  }, []);

  // Auto-scroll when messages change or loading state changes
  useEffect(() => {
    scrollToBottom();
  }, [messages, loading, scrollToBottom]);

  const handleSend = useCallback(() => {
    if (inputValue.trim() && !disabled && !loading) {
      onSendMessage(inputValue.trim());
      setInputValue('');
    }
  }, [inputValue, disabled, loading, onSendMessage, setInputValue]);

  return (
    <Container
      header={header}
      variant="stacked"
      fitHeight
      disableContentPaddings
      footer={
        <div style={{ padding: '1rem' }}>
          <div
            style={{ display: 'flex', gap: '0.5rem', alignItems: 'flex-end' }}
          >
            <div style={{ flex: 1 }}>
              <Textarea
                value={inputValue}
                onChange={({ detail }) => setInputValue(detail.value)}
                onKeyDown={(event) => {
                  if (event.detail.key === 'Enter' && !event.detail.shiftKey) {
                    event.preventDefault();
                    handleSend();
                  }
                }}
                placeholder={placeholder}
                disabled={disabled || loading}
                rows={1}
                ariaLabel="Message input"
              />
            </div>
            <Button
              onClick={handleSend}
              disabled={!inputValue.trim() || disabled || loading}
              iconName="send"
              ariaLabel="Send message"
            >
              Send
            </Button>
          </div>
        </div>
      }
    >
      <div style={{ position: 'relative', blockSize: '100%' }}>
        <div
          ref={scrollContainerRef}
          style={{
            position: 'absolute',
            inset: 0,
            overflowY: 'auto',
            padding: '1rem',
          }}
        >
          <ChatConversation messages={messages} loading={loading} />
        </div>
      </div>
    </Container>
  );
}
