/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import React from 'react';
import { useTranslation } from 'react-i18next';
import StatusIndicator from '@cloudscape-design/components/status-indicator';

import { describeAssessmentStatus } from './assessment-status';

/**
 * The single renderer for a record's `assessmentStatus`, shared by every table
 * and modal that shows the column — this used to be copy-pasted into five
 * components, so a newly added status could be handled in some of them and
 * silently mis-rendered in the rest.
 *
 * Which status maps to which indicator lives in {@link describeAssessmentStatus}
 * so it can be unit-tested against the re-assess gate's own predicate; this is
 * just the rendering. Renders nothing for a status that is unset — no assessment
 * has run, and callers supply their own placeholder for that.
 */
const AssessmentStatusIndicator: React.FC<{ status: string | undefined }> = ({
  status,
}) => {
  const { t } = useTranslation('engine-database');
  const presentation = describeAssessmentStatus(status);
  if (!presentation) return null;
  return (
    <StatusIndicator type={presentation.type}>
      {t(presentation.labelKey)}
    </StatusIndicator>
  );
};

export default AssessmentStatusIndicator;
