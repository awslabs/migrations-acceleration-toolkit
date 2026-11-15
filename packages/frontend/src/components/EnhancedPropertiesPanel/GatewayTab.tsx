/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
/**
 * Gateway Tab Component
 *
 * Manages default flow selection for gateways
 */

import { useState, useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import type Modeler from 'bpmn-js/lib/Modeler';
import type { ModdleElement } from 'bpmn-js/lib/model/Types';
import {
  Box,
  Container,
  FormField,
  Select,
  SpaceBetween,
  Alert,
} from '@cloudscape-design/components';

interface GatewayTabProps {
  element: ModdleElement | null;
  modeler: Modeler;
  readonly?: boolean;
}

export function GatewayTab({
  element,
  modeler,
  readonly = false,
}: GatewayTabProps) {
  const { t } = useTranslation('bpmn-properties');
  const [defaultFlow, setDefaultFlow] = useState<string | null>(null);
  const [outgoingFlows, setOutgoingFlows] = useState<
    Array<{ id: string; name: string }>
  >([]);

  // Load gateway data when element changes
  useEffect(() => {
    if (!element) {
      setDefaultFlow(null);
      setOutgoingFlows([]);
      return;
    }

    const businessObject = element.businessObject;
    setDefaultFlow(businessObject.default?.id || null);

    // Get outgoing flows
    const outgoing = businessObject.outgoing || [];
    const flows = outgoing.map((flow: any) => ({
      id: flow.id,
      name: flow.name || flow.id,
    }));
    setOutgoingFlows(flows);
  }, [element]);

  // Update default flow
  const handleDefaultFlowChange = (flowId: string | null) => {
    setDefaultFlow(flowId);

    if (!element) return;

    const modeling = modeler.get('modeling') as any;
    const elementRegistry = modeler.get('elementRegistry') as any;

    if (flowId) {
      const flowElement = elementRegistry.get(flowId);
      modeling.updateProperties(element, {
        default: flowElement?.businessObject,
      });
    } else {
      modeling.updateProperties(element, {
        default: undefined,
      });
    }
  };

  if (!element) {
    return (
      <Box textAlign="center" padding="l" color="text-body-secondary">
        {t('panel.noElementShort')}
      </Box>
    );
  }

  return (
    <Container>
      <SpaceBetween size="m">
        <Alert type="info">{t('gateway.infoAlert')}</Alert>

        <FormField
          label={t('gateway.defaultFlow')}
          description={t('gateway.defaultFlowDescription')}
          stretch
        >
          <Select
            selectedOption={
              defaultFlow
                ? {
                    label:
                      outgoingFlows.find((f) => f.id === defaultFlow)?.name ||
                      defaultFlow,
                    value: defaultFlow,
                  }
                : null
            }
            onChange={({ detail }) =>
              handleDefaultFlowChange(detail.selectedOption.value || null)
            }
            options={[
              { label: t('gateway.none'), value: '' },
              ...outgoingFlows.map((flow) => ({
                label: flow.name,
                value: flow.id,
              })),
            ]}
            placeholder={t('gateway.defaultFlowPlaceholder')}
            disabled={readonly || outgoingFlows.length === 0}
          />
        </FormField>

        {outgoingFlows.length === 0 && (
          <Alert type="warning">{t('gateway.noOutgoingFlows')}</Alert>
        )}
      </SpaceBetween>
    </Container>
  );
}
