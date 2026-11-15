/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import React from 'react';
import Popover from '@cloudscape-design/components/popover';
import Icon from '@cloudscape-design/components/icon';

import type { IRevisionHistory } from '@mat/engine-database-api';
import {
  FieldHistoryContent,
  type OnResolveConflictFn,
} from './FieldHistoryPanel';

export interface FieldHistoryPopoverProps {
  fieldKey: string;
  recordIndex: number;
  revisionHistory: IRevisionHistory;
  dbIdentifier?: string;
  children?: React.ReactNode;
  onResolveConflict?: OnResolveConflictFn;
}

const FieldHistoryPopover: React.FC<FieldHistoryPopoverProps> = ({
  fieldKey,
  recordIndex,
  revisionHistory,
  dbIdentifier,
  children,
  onResolveConflict,
}) => {
  return (
    <Popover
      header="Field edit history"
      size="large"
      triggerType="custom"
      renderWithPortal
      content={
        <FieldHistoryContent
          fieldKey={fieldKey}
          recordIndex={recordIndex}
          revisionHistory={revisionHistory}
          dbIdentifier={dbIdentifier}
          onResolveConflict={onResolveConflict}
        />
      }
    >
      {children ?? (
        <span
          role="button"
          tabIndex={0}
          aria-label="View field edit history"
          style={{
            cursor: 'pointer',
            display: 'inline-flex',
            alignItems: 'center',
          }}
        >
          <Icon name="list-view" size="small" />
        </span>
      )}
    </Popover>
  );
};

export default FieldHistoryPopover;
