/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { Badge } from '@cloudscape-design/components';
import { useTranslation } from 'react-i18next';

/**
 * Engine status - high-level status of the migration engine
 */
type EngineStatus = 'ready' | 'updating' | 'stopped' | 'error';

interface EngineStatusIndicatorProps {
  status: EngineStatus;
}

export function EngineStatusIndicator({ status }: EngineStatusIndicatorProps) {
  const { t } = useTranslation();

  const getStatusProps = (s: EngineStatus) => {
    switch (s) {
      case 'ready':
        return {
          color: 'green' as const,
          children: t('status.ready'),
        };
      case 'updating':
        return {
          color: 'blue' as const,
          children: t('status.updating'),
        };
      case 'stopped':
        return {
          color: 'grey' as const,
          children: t('status.stopped'),
        };
      case 'error':
        return {
          color: 'red' as const,
          children: t('status.error'),
        };
      default:
        return {
          color: 'grey' as const,
          children: s,
        };
    }
  };

  const statusProps = getStatusProps(status);
  return <Badge {...statusProps} />;
}
