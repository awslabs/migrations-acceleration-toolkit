/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { z } from 'zod';

/** Input schema for the approve task. Receives input, token, and callback per MAT user task spec. */
export const ApproveInputSchema = z.object({
  input: z.object({
    title: z.string().describe('Title of the item to approve'),
    description: z.string().optional().describe('Description of the item'),
  }),
  token: z.string().describe('Unique token identifying this task instance'),
  callback: z.url().describe('Callback URL to call when task completes'),
});

export type IApproveInput = z.TypeOf<typeof ApproveInputSchema>;

/** Output schema for the approve task (sent to callback). */
export const ApproveOutputSchema = z.object({
  approved: z.boolean().describe('Whether the item was approved'),
  message: z.string().describe('Approval or rejection message from the user'),
  decidedAt: z.iso
    .datetime()
    .describe('ISO timestamp when the decision was made'),
});

export type IApproveOutput = z.TypeOf<typeof ApproveOutputSchema>;

/** Schema for getting approve task state by token. */
export const GetApproveStateInputSchema = z.object({
  token: z.string().describe('Unique token identifying the task instance'),
});

export type IGetApproveStateInput = z.TypeOf<typeof GetApproveStateInputSchema>;

/** Schema for submitting an approval decision. */
export const SubmitApprovalInputSchema = z.object({
  token: z.string().describe('Unique token identifying the task instance'),
  approved: z.boolean().describe('Whether the item is approved'),
  message: z.string().describe('Approval or rejection message'),
});

export type ISubmitApprovalInput = z.TypeOf<typeof SubmitApprovalInputSchema>;

/** Stored state for an approve task. */
export const ApproveTaskStateSchema = z.object({
  title: z.string(),
  description: z.string().optional(),
  callback: z.string(),
  createdAt: z.iso.datetime(),
  status: z.enum(['pending', 'approved', 'rejected']),
  message: z.string().optional(),
  decidedAt: z.iso.datetime().optional(),
});

export type IApproveTaskState = z.TypeOf<typeof ApproveTaskStateSchema>;
