/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { KiroAgentTRPCContext } from '../components/KiroAgentClientProvider';

/**
 * Use the tRPC tanstack query options proxy for the kiro agent
 * (ie use the kiro agent via tanstack query)
 */
export const useKiroAgent = KiroAgentTRPCContext.useTRPC;

/**
 * Use the vanilla tRPC client for the kiro agent (ie no tanstack query)
 */
export const useKiroAgentClient = KiroAgentTRPCContext.useTRPCClient;
