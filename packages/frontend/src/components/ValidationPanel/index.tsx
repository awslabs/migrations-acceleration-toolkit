/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
/**
 * Validation Panel Component
 *
 * Displays validation errors and warnings for the workflow
 */

import {
  Box,
  Container,
  Header,
  SpaceBetween,
  Alert,
  Link,
} from '@cloudscape-design/components';
import type { ValidationError } from '../../utils/bpmn-validation';

interface ValidationPanelProps {
  errors: ValidationError[];
  onElementClick?: (elementId: string) => void;
}

export function ValidationPanel({
  errors,
  onElementClick,
}: ValidationPanelProps) {
  const errorCount = errors.filter((e) => e.severity === 'error').length;
  const warningCount = errors.filter((e) => e.severity === 'warning').length;

  if (errors.length === 0) {
    return (
      <Container>
        <Alert type="success">
          <SpaceBetween size="xs">
            <Box variant="strong">No Validation Errors</Box>
            <Box>Your workflow is valid and ready to be saved.</Box>
          </SpaceBetween>
        </Alert>
      </Container>
    );
  }

  return (
    <Container
      header={
        <Header
          variant="h2"
          description={`${errorCount} error(s), ${warningCount} warning(s)`}
        >
          Validation Results
        </Header>
      }
    >
      <SpaceBetween size="m">
        {errors.map((error, index) => (
          <Alert
            key={index}
            type={error.severity === 'error' ? 'error' : 'warning'}
          >
            <SpaceBetween size="xs">
              <Box variant="strong">{error.elementName || error.elementId}</Box>
              <Box>{error.message}</Box>
              {onElementClick &&
                error.elementId !== 'root' &&
                error.elementId !== 'workflow' && (
                  <Link onFollow={() => onElementClick(error.elementId)}>
                    Go to element
                  </Link>
                )}
            </SpaceBetween>
          </Alert>
        ))}
      </SpaceBetween>
    </Container>
  );
}
