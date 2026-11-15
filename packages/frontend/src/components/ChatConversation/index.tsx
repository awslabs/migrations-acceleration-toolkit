/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import type {
  ContentBlockOutput,
  LinkButtonData,
} from '../../hooks/ChatAgentAdapter';

import Avatar from '@cloudscape-design/chat-components/avatar';
import ChatBubble from '@cloudscape-design/chat-components/chat-bubble';
import SpaceBetween from '@cloudscape-design/components/space-between';
import Button from '@cloudscape-design/components/button';
import Link from '@cloudscape-design/components/link';
import { useNavigate } from '@tanstack/react-router';
import { parseInternalHref } from '../../utils/parse-internal-href';
import { useCallback, useState } from 'react';
import Markdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import './styles.css';

/**
 * Extended content block that includes link button support
 * alongside the generated ContentBlockOutput fields.
 */
export interface ChatContentBlock extends ContentBlockOutput {
  linkButton?: LinkButtonData | null;
}

/**
 * Extended message type that uses ChatContentBlock instead of ContentBlockOutput.
 * This allows structured UI actions (like link buttons) to be part of the message content.
 */
export interface ChatMessage {
  content: ChatContentBlock[];
  role: 'user' | 'assistant';
}

interface ChatConversationProps {
  messages: ChatMessage[];
  loading?: boolean;
}

interface ContentBlocksProps {
  contentBlocks: ChatContentBlock[];
}

/**
 * Renders a link button using Cloudscape components.
 * Internal links navigate within the app; external links open in a new tab.
 */
function LinkButton({ data }: { data: LinkButtonData }) {
  const navigate = useNavigate();

  if (data.linkType === 'internal') {
    return (
      <Button
        variant="link"
        onClick={() => {
          void navigate(parseInternalHref(data.href));
        }}
        iconName="angle-right"
        iconAlign="right"
      >
        {data.text}
      </Button>
    );
  }

  // External link
  return (
    <Link href={data.href} external variant="primary" fontSize="body-m">
      {data.text}
    </Link>
  );
}

/**
 * Avatar component for chat bubbles
 */
function ChatBubbleAvatar({
  role,
  loading,
}: {
  role: 'user' | 'assistant';
  loading?: boolean;
}) {
  if (role === 'assistant') {
    return (
      <Avatar
        color="gen-ai"
        iconName="gen-ai"
        tooltipText="Assistant"
        ariaLabel="Assistant"
        loading={loading}
      />
    );
  }

  return <Avatar initials="U" tooltipText="User" ariaLabel="User" />;
}

/**
 * Merge consecutive text blocks into one. Streamed responses are persisted
 * as one small text block per chunk; joining them lets the full markdown
 * document parse as a whole when a session is loaded from history.
 */
function coalesceTextBlocks(blocks: ChatContentBlock[]): ChatContentBlock[] {
  const merged: ChatContentBlock[] = [];
  for (const block of blocks) {
    const prev = merged[merged.length - 1];
    if (block.text && prev?.text) {
      merged[merged.length - 1] = { ...prev, text: prev.text + block.text };
    } else {
      merged.push(block);
    }
  }
  return merged;
}

/**
 * Extract all plain text from a message's content blocks.
 */
function getMessageText(content: ChatContentBlock[]): string {
  return coalesceTextBlocks(content)
    .filter((block) => block.text)
    .map((block) => block.text!)
    .join('\n');
}

/**
 * Small copy-to-clipboard button shown on text-containing chat bubbles.
 */
function CopyButton({ text }: { text: string }) {
  const [copied, setCopied] = useState(false);

  const handleCopy = useCallback(() => {
    void navigator.clipboard.writeText(text).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    });
  }, [text]);

  return (
    <Button
      variant="icon"
      iconName={copied ? 'status-positive' : 'copy'}
      ariaLabel={copied ? 'Copied' : 'Copy to clipboard'}
      onClick={handleCopy}
    />
  );
}

/**
 * Renders assistant/user text as markdown (GitHub-flavored). Safe for
 * streaming: partially received markdown re-parses on every chunk, so
 * incomplete syntax degrades to plain text until the closing marker arrives.
 */
function MarkdownText({ text }: { text: string }) {
  return (
    <div className="mat-chat-markdown">
      <Markdown remarkPlugins={[remarkGfm]}>{text}</Markdown>
    </div>
  );
}

/**
 * Component that renders the content blocks of a message,
 * including structured link buttons.
 */
function ContentBlocks({ contentBlocks }: ContentBlocksProps) {
  return (
    <SpaceBetween size="xs">
      {coalesceTextBlocks(contentBlocks).map((block, index) => {
        if (block.linkButton) {
          return (
            <div key={index}>
              <LinkButton data={block.linkButton} />
            </div>
          );
        }

        if (block.text) {
          return <MarkdownText key={index} text={block.text} />;
        }

        if (block.image) {
          const imageUrl = URL.createObjectURL(block.image.source.bytes);
          return (
            <img
              key={index}
              src={imageUrl}
              alt={`Image ${index + 1}`}
              style={{ maxWidth: '100%', borderRadius: '8px' }}
            />
          );
        }

        // if (block.toolUse) {
        //   return (
        //     <div
        //       key={index}
        //       style={{
        //         padding: '0.75rem',
        //         backgroundColor: '#f3f4f6',
        //         borderRadius: '8px',
        //         border: '1px solid #e5e7eb',
        //       }}
        //     >
        //       <div style={{ fontWeight: 'bold', marginBottom: '0.5rem' }}>
        //         🔧 Tool: {block.toolUse.name}
        //       </div>
        //       <div style={{ fontSize: '0.875rem', marginTop: '0.5rem' }}>
        //         <strong>Input:</strong>
        //         <pre
        //           style={{
        //             marginTop: '0.25rem',
        //             padding: '0.5rem',
        //             backgroundColor: '#ffffff',
        //             borderRadius: '4px',
        //             overflow: 'auto',
        //             fontSize: '0.8125rem',
        //           }}
        //         >
        //           {JSON.stringify(
        //             block.toolUse.input as Record<string, unknown>,
        //             null,
        //             2,
        //           )}
        //         </pre>
        //       </div>
        //     </div>
        //   );
        // }

        // if (block.toolResult) {
        //   return (
        //     <div
        //       key={index}
        //       style={{
        //         padding: '0.75rem',
        //         backgroundColor: '#f0fdf4',
        //         borderRadius: '8px',
        //         border: '1px solid #bbf7d0',
        //       }}
        //     >
        //       <div style={{ fontWeight: 'bold', marginBottom: '0.5rem' }}>
        //         Tool Result
        //       </div>
        //       <div style={{ fontSize: '0.875rem', color: '#6b7280' }}>
        //         <strong>Status:</strong> {block.toolResult.status}
        //       </div>
        //       <div style={{ fontSize: '0.875rem', marginTop: '0.5rem' }}>
        //         <strong>Content:</strong>
        //         {block.toolResult.content.map((content, idx) => (
        //           <div key={idx} style={{ marginTop: '0.25rem' }}>
        //             {content.text && <div>{content.text}</div>}
        //             {content.json ? (
        //               <pre
        //                 style={{
        //                   marginTop: '0.25rem',
        //                   padding: '0.5rem',
        //                   backgroundColor: '#ffffff',
        //                   borderRadius: '4px',
        //                   overflow: 'auto',
        //                   fontSize: '0.8125rem',
        //                 }}
        //               >
        //                 {JSON.stringify(
        //                   content.json as Record<string, unknown>,
        //                   null,
        //                   2,
        //                 )}
        //               </pre>
        //             ) : null}
        //           </div>
        //         ))}
        //       </div>
        //     </div>
        //   );
        // }

        return null;
      })}
    </SpaceBetween>
  );
}

/**
 * Check if a message has visible content (text, images, tool interactions, or link buttons)
 */
function hasVisibleContent(message: ChatMessage): boolean {
  return message.content.some(
    (block) =>
      (block.text && block.text.trim() !== '') ||
      block.image ||
      // TODO: consider re-enabling tools?
      // block.toolUse ||
      // block.toolResult ||
      block.linkButton,
  );
}

/**
 * ChatConversation component displays a conversation thread with messages
 * from both user and assistant roles using ChatBubble components.
 * Supports structured link buttons alongside text, images, and tool interactions.
 */
export default function ChatConversation({
  messages = [],
  loading = false,
}: ChatConversationProps) {
  // Filter out messages with no visible content (only tool use/tool results)
  // But keep the last assistant message when loading (it may be empty/pending)
  const visibleMessages = messages.filter((message, index) => {
    if (hasVisibleContent(message)) return true;
    // Keep the last message if it's an assistant message and we're loading
    // (this is the "thinking" placeholder)
    if (
      loading &&
      index === messages.length - 1 &&
      message.role === 'assistant'
    ) {
      return true;
    }
    return false;
  });

  return (
    <div role="region" aria-label="Chat conversation">
      <SpaceBetween size="m">
        {visibleMessages.map((message, index) => {
          const isUser = message.role === 'user';
          const isLastAssistantMessage =
            !isUser && index === visibleMessages.length - 1;
          const showLoading = loading && isLastAssistantMessage;
          const messageText = getMessageText(message.content);
          const hasText = messageText.length > 0;

          return (
            <ChatBubble
              key={index}
              type={isUser ? 'outgoing' : 'incoming'}
              ariaLabel={`${isUser ? 'User' : 'Assistant'} message ${index + 1}`}
              avatar={
                <ChatBubbleAvatar role={message.role} loading={showLoading} />
              }
              actions={hasText ? <CopyButton text={messageText} /> : undefined}
            >
              <ContentBlocks contentBlocks={message.content} />
            </ChatBubble>
          );
        })}
      </SpaceBetween>
    </div>
  );
}
