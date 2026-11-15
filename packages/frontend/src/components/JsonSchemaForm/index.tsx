/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
/**
 * JSON Schema Form with Cloudscape Components
 *
 * Renders a form from JSON Schema using Cloudscape Design System components.
 * Each field can be:
 * - Direct value (user enters the value)
 * - Mapped from previous task output (select from dropdown)
 *
 * This component is used for configuring service task inputs in the properties panel.
 */

import { useState, useEffect } from 'react';
import {
  FormField,
  Input,
  Select,
  SelectProps,
  Checkbox,
  SpaceBetween,
  Container,
  Tabs,
  Box,
} from '@cloudscape-design/components';

export interface JsonSchemaFormProps {
  /** JSON Schema defining the form structure */
  schema: any;
  /** Current form values */
  value: Record<string, any>;
  /** Callback when form values change */
  onChange: (value: Record<string, any>) => void;
  /** Available outputs from previous tasks for mapping */
  availableOutputs?: Array<{
    taskId: string;
    taskName: string;
    outputs: Record<string, any>; // JSON Schema properties
    isPreceding?: boolean;
  }>;
  /** Readonly mode - disables all inputs */
  readonly?: boolean;
}

interface FieldConfig {
  name: string;
  schema: any;
  mode: 'direct' | 'mapped';
  value?: any;
  mappedFrom?: string; // e.g., "TaskName.fieldName"
}

export function JsonSchemaForm({
  schema,
  value,
  onChange,
  availableOutputs = [],
  readonly = false,
}: JsonSchemaFormProps) {
  // Initialize field configs from current values
  const [fieldConfigs, setFieldConfigs] = useState<Record<string, FieldConfig>>(
    () => {
      const configs: Record<string, FieldConfig> = {};
      if (schema?.properties) {
        for (const fieldName of Object.keys(schema.properties)) {
          const fieldValue = value[fieldName];
          configs[fieldName] = {
            name: fieldName,
            schema: schema.properties[fieldName],
            mode:
              typeof fieldValue === 'string' && fieldValue.startsWith('{{')
                ? 'mapped'
                : 'direct',
            value: fieldValue,
            mappedFrom:
              typeof fieldValue === 'string' && fieldValue.startsWith('{{')
                ? fieldValue.slice(2, -2)
                : undefined,
          };
        }
      }
      return configs;
    },
  );

  // Update field configs when value prop changes (for element switching)
  // But don't override if we're just switching modes
  useEffect(() => {
    if (schema?.properties) {
      const newConfigs: Record<string, FieldConfig> = {};
      for (const fieldName of Object.keys(schema.properties)) {
        const fieldValue = value[fieldName];
        const existingConfig = fieldConfigs[fieldName];

        // If we have an existing config and the value hasn't actually changed, keep the config
        if (existingConfig && existingConfig.value === fieldValue) {
          newConfigs[fieldName] = existingConfig;
        } else {
          newConfigs[fieldName] = {
            name: fieldName,
            schema: schema.properties[fieldName],
            mode:
              typeof fieldValue === 'string' && fieldValue.startsWith('{{')
                ? 'mapped'
                : 'direct',
            value: fieldValue,
            mappedFrom:
              typeof fieldValue === 'string' && fieldValue.startsWith('{{')
                ? fieldValue.slice(2, -2)
                : undefined,
          };
        }
      }
      setFieldConfigs(newConfigs);
    }
  }, [value, schema]); // Removed fieldConfigs from deps to avoid infinite loop

  if (!schema || !schema.properties) {
    return <Box color="text-body-secondary">No schema available</Box>;
  }

  const properties = schema.properties;
  const required = schema.required || [];

  const updateField = (fieldName: string, updates: Partial<FieldConfig>) => {
    const config = fieldConfigs[fieldName] || {
      name: fieldName,
      schema: properties[fieldName],
      mode: 'direct',
      value: value[fieldName], // Preserve current value
    };

    const newConfig = { ...config, ...updates };

    setFieldConfigs({ ...fieldConfigs, [fieldName]: newConfig });

    // Update form value
    const newValue = { ...value };

    // Handle value updates based on mode
    if (newConfig.mode === 'direct') {
      // Direct mode - use the value from config
      if (newConfig.value !== undefined) {
        newValue[fieldName] = newConfig.value;
      } else if (config.value !== undefined) {
        // Keep existing value when just switching to direct mode
        newValue[fieldName] = config.value;
      }
    } else if (newConfig.mode === 'mapped') {
      // Mapped mode - use mappedFrom if available
      if (newConfig.mappedFrom) {
        newValue[fieldName] = `{{${newConfig.mappedFrom}}}`;
      } else if (
        config.value !== undefined &&
        typeof config.value === 'string' &&
        config.value.startsWith('{{')
      ) {
        // Keep existing mapping when just switching to mapped mode
        newValue[fieldName] = config.value;
      } else {
        // Don't clear the value, just keep it as is until user selects a mapping
        newValue[fieldName] = value[fieldName];
      }
    }

    onChange(newValue);
  };

  return (
    <SpaceBetween size="m">
      {Object.keys(properties).map((fieldName) => {
        const fieldSchema = properties[fieldName];
        const isRequired = required.includes(fieldName);
        const config = fieldConfigs[fieldName] || {
          name: fieldName,
          schema: fieldSchema,
          mode: 'direct',
          value: value[fieldName],
        };

        return (
          <Container key={fieldName}>
            <SpaceBetween size="s">
              <Box variant="h4">
                {fieldName}
                {isRequired && <span style={{ color: 'red' }}> *</span>}
              </Box>

              {fieldSchema.description && (
                <Box color="text-body-secondary" fontSize="body-s">
                  {fieldSchema.description}
                </Box>
              )}

              {readonly ? (
                // Readonly mode - show the value with task name if mapped
                <Box padding={{ top: 's' }}>
                  {config.mode === 'mapped' ? (
                    <FormField label="Mapped from">
                      <Input
                        value={(() => {
                          // Convert task ID back to task name for display
                          const mappedValue = config.mappedFrom || config.value;
                          if (typeof mappedValue === 'string') {
                            // Extract task ID and field from the mapping
                            const match = mappedValue.match(/^(.+?)\.(.+)$/);
                            if (match) {
                              const [, taskId, field] = match;
                              // Find the task in availableOutputs to get its name
                              const task = availableOutputs.find(
                                (t) => t.taskId === taskId,
                              );
                              if (task) {
                                return `${task.taskName}.${field}`;
                              }
                            }
                          }
                          return mappedValue;
                        })()}
                        disabled
                      />
                    </FormField>
                  ) : (
                    renderDirectValueInput(
                      fieldName,
                      fieldSchema,
                      config.value,
                      () => {}, // No-op in readonly mode
                      true, // Pass readonly flag
                    )
                  )}
                </Box>
              ) : (
                <Tabs
                  tabs={[
                    {
                      id: 'direct',
                      label: 'Direct Value',
                      content: (
                        <Box padding={{ top: 's' }}>
                          {renderDirectValueInput(
                            fieldName,
                            fieldSchema,
                            config.value,
                            (val) =>
                              updateField(fieldName, {
                                mode: 'direct',
                                value: val,
                              }),
                            false,
                          )}
                        </Box>
                      ),
                    },
                    {
                      id: 'mapped',
                      label: 'Mapped',
                      content: (
                        <Box padding={{ top: 's' }}>
                          {renderMappingSelect(
                            fieldName,
                            fieldSchema,
                            config.mappedFrom,
                            availableOutputs,
                            (mappedFrom) =>
                              updateField(fieldName, {
                                mode: 'mapped',
                                mappedFrom,
                              }),
                          )}
                        </Box>
                      ),
                    },
                  ]}
                  activeTabId={config.mode}
                  onChange={({ detail }) => {
                    const newMode = detail.activeTabId as 'direct' | 'mapped';
                    // When switching modes, keep the current value
                    updateField(fieldName, { mode: newMode });
                  }}
                />
              )}
            </SpaceBetween>
          </Container>
        );
      })}
    </SpaceBetween>
  );
}

/**
 * Render input for direct value based on JSON Schema type
 */
function renderDirectValueInput(
  fieldName: string,
  fieldSchema: any,
  value: any,
  onChange: (value: any) => void,
  readonly = false,
) {
  const type = fieldSchema.type;

  switch (type) {
    case 'string':
      if (fieldSchema.enum) {
        // Enum - use Select
        const options: SelectProps.Option[] = fieldSchema.enum.map(
          (val: string) => ({
            value: val,
            label: val,
          }),
        );
        return (
          <FormField label="Value">
            <Select
              selectedOption={value ? { value, label: value } : null}
              onChange={({ detail }) => onChange(detail.selectedOption.value)}
              options={options}
              placeholder="Select value"
              disabled={readonly}
            />
          </FormField>
        );
      }
      // Regular string
      return (
        <FormField label="Value">
          <Input
            value={value || ''}
            onChange={({ detail }) => onChange(detail.value)}
            placeholder={fieldSchema.description || `Enter ${fieldName}`}
            disabled={readonly}
          />
        </FormField>
      );

    case 'number':
    case 'integer':
      return (
        <FormField label="Value">
          <Input
            type="number"
            value={value?.toString() || ''}
            onChange={({ detail }) => {
              const num =
                type === 'integer'
                  ? parseInt(detail.value)
                  : parseFloat(detail.value);
              onChange(isNaN(num) ? undefined : num);
            }}
            placeholder={fieldSchema.description || `Enter ${fieldName}`}
            disabled={readonly}
          />
        </FormField>
      );

    case 'boolean':
      return (
        <FormField label="Value">
          <Checkbox
            checked={value || false}
            onChange={({ detail }) => onChange(detail.checked)}
            disabled={readonly}
          >
            {fieldSchema.description || fieldName}
          </Checkbox>
        </FormField>
      );

    case 'array':
      return (
        <FormField label="Value" description="Enter JSON array">
          <Input
            value={value ? JSON.stringify(value) : '[]'}
            onChange={({ detail }) => {
              try {
                const parsed = JSON.parse(detail.value);
                onChange(Array.isArray(parsed) ? parsed : []);
              } catch {
                // Keep as string until valid JSON
              }
            }}
            placeholder='["item1", "item2"]'
            disabled={readonly}
          />
        </FormField>
      );

    case 'object':
      return (
        <FormField label="Value" description="Enter JSON object">
          <Input
            value={value ? JSON.stringify(value) : '{}'}
            onChange={({ detail }) => {
              try {
                const parsed = JSON.parse(detail.value);
                onChange(typeof parsed === 'object' ? parsed : {});
              } catch {
                // Keep as string until valid JSON
              }
            }}
            placeholder='{"key": "value"}'
            disabled={readonly}
          />
        </FormField>
      );

    default:
      return (
        <FormField label="Value">
          <Input
            value={value?.toString() || ''}
            onChange={({ detail }) => onChange(detail.value)}
            placeholder={`Enter ${fieldName}`}
            disabled={readonly}
          />
        </FormField>
      );
  }
}

/**
 * Render select for mapping from previous task outputs
 */
function renderMappingSelect(
  fieldName: string,
  fieldSchema: any,
  mappedFrom: string | undefined,
  availableOutputs: Array<{
    taskId: string;
    taskName: string;
    outputs: Record<string, any>;
    isPreceding?: boolean;
  }>,
  onChange: (mappedFrom: string) => void,
) {
  // Get the expected type for this input field
  const expectedType = fieldSchema.type;
  const expectedEnum = fieldSchema.enum;

  // Build options from available outputs, filtering by type
  const options: SelectProps.Option[] = [];

  for (const task of availableOutputs) {
    const taskLabel = task.taskName || task.taskId;
    const isPreceding = task.isPreceding !== false; // Default to true if not specified

    // Add each output field from this task
    if (task.outputs && typeof task.outputs === 'object') {
      for (const [outputField, outputSchema] of Object.entries(task.outputs)) {
        // Extract the actual type from the schema (handle nested structure)
        const actualSchema = outputSchema as any;
        const outputType = actualSchema?.type;
        const outputEnum = actualSchema?.enum;
        const outputDescription = actualSchema?.description;

        // Type compatibility check
        // If either side has no type specified, allow the mapping (any type)
        let isTypeCompatible = false;

        if (!expectedType || !outputType) {
          // If either side has no type specified, allow any mapping
          isTypeCompatible = true;
        } else if (outputType === 'any' || expectedType === 'any') {
          // 'any' type can be mapped to/from anything
          isTypeCompatible = true;
        } else if (expectedType === outputType) {
          // Exact type match
          isTypeCompatible = true;

          // For enums, check if values are compatible
          if (expectedEnum && outputEnum) {
            // Both have enums - check if output enum values are subset of expected
            const expectedValues = new Set(expectedEnum);
            isTypeCompatible = outputEnum.every((v: any) =>
              expectedValues.has(v),
            );
          }
        } else if (
          expectedType === 'string' &&
          (outputType === 'number' ||
            outputType === 'integer' ||
            outputType === 'boolean')
        ) {
          // Numbers and booleans can be safely converted to strings
          isTypeCompatible = true;
        }
        // Note: We don't allow string→number conversion as it's unsafe

        // Determine if this option should be disabled
        const isDisabled = !isPreceding || !isTypeCompatible;
        let disabledReason: string | undefined;

        if (!isPreceding) {
          disabledReason = 'This task does not precede the current task';
        } else if (!isTypeCompatible) {
          disabledReason = `Type mismatch: Cannot map ${outputType || 'unknown'} to ${expectedType}`;
        }

        // Clean up the field name for display (remove input./output. prefix if present)
        const displayField = outputField.replace(/^(input|output)\./, '');
        const fieldCategory = outputField.startsWith('input.')
          ? 'Input'
          : outputField.startsWith('output.')
            ? 'Output'
            : 'Field';

        // Add all outputs, but disable incompatible or non-preceding ones
        // For root-level workflow inputs (empty taskId), use $input prefix
        // For data variables ($data taskId), don't add prefix - the field name is already the top-level key
        let valuePrefix: string;
        let labelPrefix: string;
        if (task.taskId === '$data') {
          valuePrefix = ''; // Data variables are already top-level keys
          labelPrefix = 'Data Variable: ';
        } else if (task.taskId) {
          valuePrefix = `${task.taskId}.`;
          labelPrefix = `${taskLabel}.`;
        } else {
          valuePrefix = '$input.';
          labelPrefix = 'Workflow Input: ';
        }

        options.push({
          value: `${valuePrefix}${outputField}`, // Use task ID internally with full field name, or $input for workflow inputs
          label: `${labelPrefix}${displayField}`, // Display task name with clean field name
          description: `${fieldCategory} from ${taskLabel} (${task.taskId || 'Workflow'}) - ${outputDescription || 'No description'} [${outputType || 'any'}]`,
          disabled: isDisabled,
          disabledReason,
        });
      }
    }
  }

  if (options.length === 0) {
    return (
      <Box color="text-body-secondary">
        No outputs available from previous tasks. Complete previous tasks first
        or use direct value.
      </Box>
    );
  }

  return (
    <FormField
      label="Map from"
      description="Select which task output to use for this field"
    >
      <Select
        selectedOption={
          mappedFrom
            ? options.find((o) => o.value === mappedFrom) || null
            : null
        }
        onChange={({ detail }) => onChange(detail.selectedOption.value || '')}
        options={options}
        placeholder="Select task output"
        filteringType="auto"
      />
    </FormField>
  );
}
