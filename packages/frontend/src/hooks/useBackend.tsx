/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { BackendTRPCContext } from '../components/BackendClientProvider';

/**
 * Use the tRPC tanstack query options proxy (ie use the backend via tanstack query)
 */
export const useBackend = BackendTRPCContext.useTRPC;

/**
 * Use the vanilla tRPC client (ie no tanstack query)
 */
export const useBackendClient = BackendTRPCContext.useTRPCClient;
