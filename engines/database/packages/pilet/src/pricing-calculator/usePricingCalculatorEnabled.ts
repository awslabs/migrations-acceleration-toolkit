/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
/**
 * Reads whether the AWS Pricing Calculator integration is enabled for this
 * engine, and keeps it live. The value is owned + persisted by the engine
 * (configured from MAT Admin → Engines → "<engine>" → Settings); the pilet
 * reads it from its
 * own engine API (same-origin) via `config.get` and subscribes to
 * `config.onChange` so a change made while the page is open takes effect
 * immediately — without a manual reload.
 *
 * Defaults to `false` (off) until the value has loaded, matching the engine's
 * declared default, so the calculator UI stays hidden unless explicitly enabled.
 */
import { useEffect, useMemo, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';

import { useEngineDatabaseApi } from '../api-client';
import { createEngineDatabaseApiClient } from '../api-client';

const ENABLE_PRICING_CALCULATOR_KEY = 'enablePricingCalculator';

function readFlag(values: Record<string, unknown> | undefined): boolean {
  return values?.[ENABLE_PRICING_CALCULATOR_KEY] === true;
}

export function usePricingCalculatorEnabled(engineUrl: string): boolean {
  const api = useEngineDatabaseApi();
  const queryClient = useQueryClient();

  const configQuery = useQuery(api.config.get.queryOptions());
  const [enabled, setEnabled] = useState(false);

  // Seed / update from the query result.
  useEffect(() => {
    if (configQuery.data) {
      setEnabled(readFlag(configQuery.data.values));
    }
  }, [configQuery.data]);

  // Live updates: subscribe to config changes on this engine. The client is
  // memoized on engineUrl so a URL change rebuilds it and the effect below
  // re-subscribes against the new client (not a stale one).
  const trpcClient = useMemo(
    () => createEngineDatabaseApiClient(engineUrl),
    [engineUrl],
  );

  useEffect(() => {
    const subscription = trpcClient.config.onChange.subscribe(undefined, {
      onData: (data: { values: Record<string, unknown> }) => {
        setEnabled(readFlag(data.values));
        // Keep the query cache in sync for any other reader.
        queryClient.setQueryData(api.config.get.queryKey(), {
          values: data.values as Record<string, string | boolean>,
        });
      },
      onError: (err: unknown) => {
        console.error('[PricingCalculator] config subscription error:', err);
      },
    });
    return () => {
      subscription.unsubscribe();
    };
  }, [trpcClient, api.config.get, queryClient]);

  return enabled;
}
