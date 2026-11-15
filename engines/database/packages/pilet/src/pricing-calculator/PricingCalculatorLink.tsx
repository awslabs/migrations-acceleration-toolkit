/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
/**
 * Per-row "Open in AWS Pricing Calculator" action for the assessment results table.
 *
 * On click it fetches the estimate document for THIS row from the engine backend
 * (`reviewAssessment.getPricingCalculatorEstimate`), POSTs it to the calculator
 * client-side, and opens the resulting shareable link in a new tab. A fresh link is
 * generated on every click (no caching). On failure it falls back to opening the
 * empty config route so the user can still enter the values manually.
 */

import React, { useCallback, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useQueryClient } from '@tanstack/react-query';
import Button from '@cloudscape-design/components/button';
import Popover from '@cloudscape-design/components/popover';
import StatusIndicator from '@cloudscape-design/components/status-indicator';

import { useEngineDatabaseApi } from '../api-client';
import { postCalculatorEstimate, configRouteUrl } from './client';

/**
 * Redirect a previously-opened tab to `url`, or open a fresh tab if we lost the
 * handle (e.g. the placeholder was blocked). Navigating an already-open tab is
 * not subject to the popup blocker, so this reliably lands the user on the URL.
 */
function navigateTab(tab: Window | null, url: string): void {
  if (tab && !tab.closed) {
    tab.location.href = url;
  } else {
    // Placeholder was blocked/closed — try a direct open as a last resort.
    window.open(url, '_blank', 'noopener,noreferrer');
  }
}

export const PricingCalculatorLink: React.FC<{
  token: string;
  recordIndex: number;
  hasRecommendation: boolean;
}> = ({ token, recordIndex, hasRecommendation }) => {
  const { t } = useTranslation('engine-database');
  const api = useEngineDatabaseApi();
  const queryClient = useQueryClient();
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);

  const handleClick = useCallback(async () => {
    setFailed(false);
    setLoading(true);
    // Open a placeholder tab synchronously within the click gesture so the
    // popup blocker allows it. IMPORTANT: do NOT pass `noopener` here — with
    // `noopener` the browser returns `null` and we lose the handle we need to
    // redirect the tab, leaving the user on a blank page. We null out `opener`
    // ourselves below to still prevent reverse-tabnabbing.
    const tab = window.open('', '_blank');
    if (tab) {
      try {
        tab.opener = null;
      } catch {
        // Cross-origin/opener restrictions — safe to ignore.
      }
      // Show a hint while the estimate is being created (the tab is same-origin
      // about:blank until we redirect it, so this write is allowed).
      try {
        tab.document.write(t('pricingCalculator.loadingTab'));
      } catch {
        // Ignore if the document is not writable.
      }
    }

    // Fetch the backend-built estimate for this record. Use fetchQuery with a
    // zero staleTime so every click gets a fresh estimate (no caching).
    let slug: string | undefined;
    try {
      const result = await queryClient.fetchQuery(
        api.reviewAssessment.getPricingCalculatorEstimate.queryOptions(
          { token, recordIndex },
          { staleTime: 0, gcTime: 0 },
        ),
      );
      slug = result.slug;
      if (!result.estimate) {
        throw new Error('No recommendation available for this record');
      }
      const url = await postCalculatorEstimate(
        result.estimate,
        result.saveAsEndpoint,
      );
      navigateTab(tab, url);
    } catch (err) {
      // Graceful fallback: open the empty config route for manual entry.
      console.error('[PricingCalculatorLink] failed:', err);
      setFailed(true);
      navigateTab(tab, configRouteUrl(slug ?? 'RDSSQLServer'));
    } finally {
      setLoading(false);
    }
  }, [api, queryClient, token, recordIndex, t]);

  if (!hasRecommendation) {
    return <span>-</span>;
  }

  const button = (
    <Button
      variant="inline-link"
      iconName="external"
      iconAlign="right"
      loading={loading}
      onClick={handleClick}
      ariaLabel={t('pricingCalculator.openAriaLabel')}
    >
      {t('pricingCalculator.open')}
    </Button>
  );

  if (failed) {
    return (
      <Popover
        dismissButton={false}
        position="top"
        size="small"
        triggerType="custom"
        content={
          <StatusIndicator type="warning">
            {t('pricingCalculator.fallbackNotice')}
          </StatusIndicator>
        }
      >
        {button}
      </Popover>
    );
  }

  return button;
};

export default PricingCalculatorLink;
