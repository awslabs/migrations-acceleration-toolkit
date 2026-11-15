/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import React from 'react';
import Icon from '@cloudscape-design/components/icon';

import type { IRevisionHistory } from '@mat/engine-database-api';
import { hasManualEdit } from './revision-history-utils';

export interface EditedFieldIndicatorProps {
  fieldKey: string;
  recordIndex: number;
  revisionHistory: IRevisionHistory;
}

const EditedFieldIndicator: React.FC<EditedFieldIndicatorProps> = ({
  fieldKey,
  recordIndex,
  revisionHistory,
}) => {
  if (!hasManualEdit(revisionHistory, recordIndex, fieldKey)) {
    return null;
  }

  return (
    <Icon
      name="status-info"
      size="small"
      variant="subtle"
      aria-label="Manually edited"
    />
  );
};

export default EditedFieldIndicator;
