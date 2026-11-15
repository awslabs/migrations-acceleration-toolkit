/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { z } from 'zod';

export const InvokeInputSchema = z.object({
  message: z.string(),
  sessionId: z.string(),
  metadata: z
    .object({
      currentUrl: z.string().optional(),
    })
    .optional(),
});

export type InvokeInput = z.infer<typeof InvokeInputSchema>;

export const ToolUseDataSchema = z.object({
  toolUseId: z.string(),
  name: z.string(),
  input: z.record(z.string(), z.unknown()),
});

export type ToolUseData = z.infer<typeof ToolUseDataSchema>;

export const ToolResultDataSchema = z.object({
  toolUseId: z.string(),
  status: z.string(),
  content: z.array(z.record(z.string(), z.unknown())),
});

export type ToolResultData = z.infer<typeof ToolResultDataSchema>;

export const LinkButtonSchema = z.object({
  href: z.string(),
  linkType: z.enum(['internal', 'external']),
  text: z.string(),
});

export type LinkButton = z.infer<typeof LinkButtonSchema>;

export const InvokeOutputSchema = z.object({
  message: z.string().nullish(),
  toolUse: ToolUseDataSchema.nullish(),
  toolResult: ToolResultDataSchema.nullish(),
  linkButton: LinkButtonSchema.nullish(),
});

export type InvokeOutput = z.infer<typeof InvokeOutputSchema>;

export const RoleSchema = z.enum(['user', 'assistant']);

export type Role = z.infer<typeof RoleSchema>;

export const ToolUseSchema = z.object({
  input: z.unknown(),
  name: z.string(),
  toolUseId: z.string(),
});

export const ToolResultStatusSchema = z.enum(['success', 'error']);

export const ToolResultContentSchema = z.object({
  image: z.unknown().nullish(),
  json: z.unknown().nullish(),
  text: z.string().nullish(),
});

export const ToolResultSchema = z.object({
  content: z.array(ToolResultContentSchema),
  status: ToolResultStatusSchema,
  toolUseId: z.string(),
});

export const ContentBlockSchema = z.object({
  image: z.unknown().nullish(),
  text: z.string().nullish(),
  toolResult: ToolResultSchema.nullish(),
  toolUse: ToolUseSchema.nullish(),
  linkButton: LinkButtonSchema.nullish(),
});

export type ContentBlock = z.infer<typeof ContentBlockSchema>;

export const MessageSchema = z.object({
  content: z.array(ContentBlockSchema),
  role: RoleSchema,
});

export type Message = z.infer<typeof MessageSchema>;

export const ListMessagesOutputSchema = z.object({
  messages: z.array(MessageSchema),
});

export type ListMessagesOutput = z.infer<typeof ListMessagesOutputSchema>;

export const ChatSessionSchema = z.object({
  createdAt: z.string(),
  updatedAt: z.string(),
  sessionId: z.string(),
  title: z.string().optional(),
});

export type ChatSession = z.infer<typeof ChatSessionSchema>;
