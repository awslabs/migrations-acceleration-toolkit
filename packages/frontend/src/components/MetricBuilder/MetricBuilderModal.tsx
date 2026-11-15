/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import {
  Box,
  Button,
  Modal,
  SpaceBetween,
} from '@cloudscape-design/components';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { INITIAL_WIDGET } from '../../routes/metric-builder.helpers';
import { MetricBuilder } from './index';
import type { Widget } from ':mat/backend';

// Builds a widget in a draft the parent only receives on Add — dismissing
// discards it. `initialWidget` seeds an edit of an existing widget.
export function MetricBuilderModal({
  visible,
  initialWidget,
  onDismiss,
  onSave,
}: {
  visible: boolean;
  initialWidget?: Widget;
  onDismiss: () => void;
  onSave: (widget: Widget) => void;
}) {
  const { t } = useTranslation('metrics');
  const [widget, setWidget] = useState<Widget>(initialWidget ?? INITIAL_WIDGET);

  // Reseed each time the modal opens so a fresh Add starts blank and an edit
  // starts from the widget being edited.
  useEffect(() => {
    if (visible) setWidget(initialWidget ?? INITIAL_WIDGET);
  }, [visible, initialWidget]);

  const canSave = widget.metrics.length > 0;

  return (
    <Modal
      visible={visible}
      onDismiss={onDismiss}
      size="max"
      header={t('modal.title')}
      footer={
        <Box float="right">
          <SpaceBetween direction="horizontal" size="xs">
            <Button variant="link" onClick={onDismiss}>
              {t('modal.cancel')}
            </Button>
            <Button
              variant="primary"
              disabled={!canSave}
              onClick={() => onSave(widget)}
            >
              {t('modal.add')}
            </Button>
          </SpaceBetween>
        </Box>
      }
    >
      {/* Fixed-height, internally scrolled body so preview state changes (chart
          ↔ spinner) don't resize the dialog. */}
      <div style={{ height: '75vh', overflowY: 'auto' }}>
        <MetricBuilder widget={widget} onWidgetChange={setWidget} />
      </div>
    </Modal>
  );
}
