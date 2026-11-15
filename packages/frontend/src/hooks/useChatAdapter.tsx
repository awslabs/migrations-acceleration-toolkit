/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import type { ChatAgentAdapter } from './ChatAgentAdapter';
import { useKiroAdapter } from './useKiroAdapter';

/**
 * Returns the ChatAgentAdapter for the chat drawer.
 * AgentChatDrawer uses this hook to be agent-agnostic.
 */
export function useChatAdapter(): ChatAgentAdapter {
  return useKiroAdapter();
}
