/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { z } from 'zod';

/** Canonical set of source database engines the platform supports. */
export const SOURCE_ENGINES = ['oracle', 'sqlserver'] as const;

/** Zod schema for a source database engine. */
export const SourceEngineSchema = z.enum(SOURCE_ENGINES);

export type SourceEngine = z.infer<typeof SourceEngineSchema>;
