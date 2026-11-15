/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
/**
 * DurationPopover — Shared duration display with popover details.
 *
 * Shows a formatted duration string (e.g. "3h 12m") that opens a popover
 * with the exact started/ended timestamps when clicked.
 *
 * Renders nothing if startedAt is not provided.
 */

import {
  Box,
  BoxProps,
  Popover,
  SpaceBetween,
} from '@cloudscape-design/components';
import { useTranslation } from 'react-i18next';
import { useLiveDuration } from '../../hooks/useLiveDuration';

export interface DurationPopoverProps {
  /** ISO timestamp for start time */
  startedAt?: string | null;
  /** ISO timestamp for end time (omit or null for still running → uses Date.now()) */
  endedAt?: string | null;
  /** Font size for the trigger text, e.g. 12, '0.75rem', '12px' (default: inherits from parent) */
  fontSize?: BoxProps.FontSize;
}

export function DurationPopover({
  startedAt,
  endedAt,
  fontSize,
}: DurationPopoverProps) {
  const { t } = useTranslation('migrations');
  const duration = useLiveDuration(startedAt, endedAt);

  if (!duration) return null;

  return (
    <Popover
      renderWithPortal
      header={t('execution.duration')}
      content={
        <SpaceBetween size="xs">
          <Box variant="awsui-key-label">{t('execution.started')}</Box>
          <Box>{startedAt}</Box>
          <Box variant="awsui-key-label">{t('execution.ended')}</Box>
          <Box>{endedAt ?? '-'}</Box>
        </SpaceBetween>
      }
    >
      <Box fontSize={fontSize}>
        {t('execution.durationValue', { duration })}
      </Box>
    </Popover>
  );
}
