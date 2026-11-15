/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
export interface McpServerConfig {
  command?: string;
  args?: string[];
  url?: string;
  headers?: Record<string, string>;
}

export interface ChatAgentConfig {
  name: string;
  description: string;
  prompt: string;
  mcpServers: Record<string, McpServerConfig>;
  tools: string[];
  toolAliases: Record<string, string>;
  allowedTools: string[];
  resources: string[];
  hooks: Record<string, unknown>;
  toolsSettings: Record<string, unknown>;
  useLegacyMcpJson: boolean;
  model: string;
}
