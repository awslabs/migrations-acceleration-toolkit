/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
/**
 * Custom Replace Menu Provider for BPMN Modeler
 *
 * Restricts the replace menu (wrench icon) to only show supported element types.
 * Filters out:
 * - Manual Task, Script Task, Business Rule Task
 * - Unsupported gateway and event types
 */

export default class CustomReplaceMenuProvider {
  private _popupMenu: any;
  private _modeling: any;
  private _moddle: any;
  private _bpmnReplace: any;
  private _rules: any;
  private _translate: any;

  static $inject = [
    'popupMenu',
    'modeling',
    'moddle',
    'bpmnReplace',
    'rules',
    'translate',
  ];

  constructor(
    popupMenu: any,
    modeling: any,
    moddle: any,
    bpmnReplace: any,
    rules: any,
    translate: any,
  ) {
    this._popupMenu = popupMenu;
    this._modeling = modeling;
    this._moddle = moddle;
    this._bpmnReplace = bpmnReplace;
    this._rules = rules;
    this._translate = translate;

    // Register with high priority to override default provider
    popupMenu.registerProvider('bpmn-replace', 1100, this);
  }

  getPopupMenuEntries(element: any) {
    const businessObject = element.businessObject;

    // Suppress unused variable warnings for variables stored for bpmn-js
    void this._popupMenu;
    void this._modeling;
    void this._moddle;
    void this._rules;

    // Define allowed replacements for each element type
    const allowedReplacements: Record<string, string[]> = {
      'bpmn:Task': [
        'bpmn:ServiceTask',
        'bpmn:UserTask',
        'bpmn:SendTask',
        'bpmn:ReceiveTask',
        'bpmn:CallActivity',
      ],
      'bpmn:ServiceTask': [
        'bpmn:Task',
        'bpmn:UserTask',
        'bpmn:SendTask',
        'bpmn:ReceiveTask',
        'bpmn:CallActivity',
      ],
      'bpmn:UserTask': [
        'bpmn:Task',
        'bpmn:ServiceTask',
        'bpmn:SendTask',
        'bpmn:ReceiveTask',
        'bpmn:CallActivity',
      ],
      'bpmn:SendTask': [
        'bpmn:Task',
        'bpmn:ServiceTask',
        'bpmn:UserTask',
        'bpmn:ReceiveTask',
        'bpmn:CallActivity',
      ],
      'bpmn:ReceiveTask': [
        'bpmn:Task',
        'bpmn:ServiceTask',
        'bpmn:UserTask',
        'bpmn:SendTask',
        'bpmn:CallActivity',
      ],
      'bpmn:CallActivity': [
        'bpmn:Task',
        'bpmn:ServiceTask',
        'bpmn:UserTask',
        'bpmn:SendTask',
        'bpmn:ReceiveTask',
      ],
      'bpmn:ExclusiveGateway': ['bpmn:ParallelGateway'],
      'bpmn:ParallelGateway': ['bpmn:ExclusiveGateway'],
    };

    const currentType = businessObject.$type;
    const allowed = allowedReplacements[currentType];

    if (!allowed) {
      // No replacements for this element type
      return {};
    }

    // Get the default replace menu entries
    const bpmnReplace = this._bpmnReplace;
    const entries: any = {};

    // Define replacement options
    const replacementOptions: Record<
      string,
      { label: string; className: string }
    > = {
      'bpmn:Task': { label: 'Task', className: 'bpmn-icon-task' },
      'bpmn:ServiceTask': {
        label: 'Service Task',
        className: 'bpmn-icon-service-task',
      },
      'bpmn:UserTask': { label: 'User Task', className: 'bpmn-icon-user-task' },
      'bpmn:SendTask': { label: 'Send Task', className: 'bpmn-icon-send-task' },
      'bpmn:ReceiveTask': {
        label: 'Receive Task',
        className: 'bpmn-icon-receive-task',
      },
      'bpmn:CallActivity': {
        label: 'Call Activity',
        className: 'bpmn-icon-call-activity',
      },
      'bpmn:ExclusiveGateway': {
        label: 'Exclusive Gateway',
        className: 'bpmn-icon-gateway-xor',
      },
      'bpmn:ParallelGateway': {
        label: 'Parallel Gateway',
        className: 'bpmn-icon-gateway-parallel',
      },
    };

    // Build entries for allowed replacements
    allowed.forEach((targetType) => {
      const option = replacementOptions[targetType];
      if (option) {
        entries[`replace-with-${targetType}`] = {
          label: this._translate(option.label),
          className: option.className,
          action: () => {
            bpmnReplace.replaceElement(element, { type: targetType });
          },
        };
      }
    });

    return entries;
  }

  getHeaderEntries(element: any) {
    return {};
  }
}
