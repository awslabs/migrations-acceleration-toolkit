/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { StatusIndicator } from '@cloudscape-design/components';
import { useTranslation } from 'react-i18next';

/**
 * A workflow execution's status, as reported by the orchestrator.
 *
 * Widened to `string` so callers can pass a status straight from the API without
 * narrowing it first; anything unrecognised falls through to an info indicator
 * showing the raw value.
 */
export function ExecutionStatusIndicator({
  status,
  iconAriaLabel,
}: {
  status: string;
  iconAriaLabel?: string;
}) {
  const { t } = useTranslation('migrations');

  switch (status) {
    case 'end':
      return (
        <StatusIndicator type="success" iconAriaLabel={iconAriaLabel}>
          {t('execution.statusCompleted')}
        </StatusIndicator>
      );
    case 'running':
      return (
        <StatusIndicator type="in-progress" iconAriaLabel={iconAriaLabel}>
          {t('execution.statusRunning')}
        </StatusIndicator>
      );
    case 'wait':
      return (
        <StatusIndicator type="pending" iconAriaLabel={iconAriaLabel}>
          {t('execution.statusWaiting')}
        </StatusIndicator>
      );
    case 'terminated':
      return (
        <StatusIndicator type="error" iconAriaLabel={iconAriaLabel}>
          {t('execution.statusTerminated')}
        </StatusIndicator>
      );
    default:
      return (
        <StatusIndicator type="info" iconAriaLabel={iconAriaLabel}>
          {status}
        </StatusIndicator>
      );
  }
}
