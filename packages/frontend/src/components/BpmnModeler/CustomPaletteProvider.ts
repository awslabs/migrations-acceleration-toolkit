/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
/**
 * Custom Palette Provider for BPMN Modeler
 *
 * Restricts the palette to only show supported element types:
 * - Tasks: Service, User, Send, Receive, CallActivity
 * - Gateways: Exclusive, Parallel
 * - Events: Start, End
 * - Connections: Sequence Flow
 */

export default class CustomPaletteProvider {
  private _palette: any;
  private _create: any;
  private _elementFactory: any;
  private _spaceTool: any;
  private _lassoTool: any;
  private _handTool: any;
  private _globalConnect: any;
  private _translate: any;

  static $inject = [
    'palette',
    'create',
    'elementFactory',
    'spaceTool',
    'lassoTool',
    'handTool',
    'globalConnect',
    'translate',
  ];

  constructor(
    palette: any,
    create: any,
    elementFactory: any,
    spaceTool: any,
    lassoTool: any,
    handTool: any,
    globalConnect: any,
    translate: any,
  ) {
    this._palette = palette;
    this._create = create;
    this._elementFactory = elementFactory;
    this._spaceTool = spaceTool;
    this._lassoTool = lassoTool;
    this._handTool = handTool;
    this._globalConnect = globalConnect;
    this._translate = translate;

    palette.registerProvider(this);
  }

  getPaletteEntries() {
    const {
      _create: create,
      _elementFactory: elementFactory,
      _spaceTool: spaceTool,
      _lassoTool: lassoTool,
      _handTool: handTool,
      _globalConnect: globalConnect,
      _translate: translate,
    } = this;

    // Suppress unused variable warning for _palette (stored for bpmn-js)
    void this._palette;

    function createAction(
      type: string,
      group: string,
      className: string,
      title: string,
      options?: any,
    ) {
      function createListener(event: any) {
        const shape = elementFactory.createShape({ type, ...options });
        create.start(event, shape);
      }

      return {
        group,
        className,
        title: translate(title),
        action: {
          dragstart: createListener,
          click: createListener,
        },
      };
    }

    return {
      'hand-tool': {
        group: 'tools',
        className: 'bpmn-icon-hand-tool',
        title: translate('Activate the hand tool'),
        action: {
          click: function (event: any) {
            handTool.activateHand(event);
          },
        },
      },
      'lasso-tool': {
        group: 'tools',
        className: 'bpmn-icon-lasso-tool',
        title: translate('Activate the lasso tool'),
        action: {
          click: function (event: any) {
            lassoTool.activateSelection(event);
          },
        },
      },
      'space-tool': {
        group: 'tools',
        className: 'bpmn-icon-space-tool',
        title: translate('Activate the create/remove space tool'),
        action: {
          click: function (event: any) {
            spaceTool.activateSelection(event);
          },
        },
      },
      'global-connect-tool': {
        group: 'tools',
        className: 'bpmn-icon-connection-multi',
        title: translate('Activate the global connect tool'),
        action: {
          click: function (event: any) {
            globalConnect.start(event);
          },
        },
      },
      'tool-separator': {
        group: 'tools',
        separator: true,
      },
      'create.start-event': createAction(
        'bpmn:StartEvent',
        'event',
        'bpmn-icon-start-event-none',
        'Create StartEvent',
      ),
      'create.end-event': createAction(
        'bpmn:EndEvent',
        'event',
        'bpmn-icon-end-event-none',
        'Create EndEvent',
      ),
      'create.exclusive-gateway': createAction(
        'bpmn:ExclusiveGateway',
        'gateway',
        'bpmn-icon-gateway-xor',
        'Create Exclusive Gateway',
      ),
      'create.parallel-gateway': createAction(
        'bpmn:ParallelGateway',
        'gateway',
        'bpmn-icon-gateway-parallel',
        'Create Parallel Gateway',
      ),
      'create.service-task': createAction(
        'bpmn:ServiceTask',
        'activity',
        'bpmn-icon-service-task',
        'Create Service Task',
      ),
      'create.user-task': createAction(
        'bpmn:UserTask',
        'activity',
        'bpmn-icon-user-task',
        'Create User Task',
      ),
      'create.send-task': createAction(
        'bpmn:SendTask',
        'activity',
        'bpmn-icon-send-task',
        'Create Send Task',
      ),
      'create.receive-task': createAction(
        'bpmn:ReceiveTask',
        'activity',
        'bpmn-icon-receive-task',
        'Create Receive Task',
      ),
      'create.call-activity': createAction(
        'bpmn:CallActivity',
        'activity',
        'bpmn-icon-call-activity',
        'Create Call Activity (Nested Workflow)',
      ),
    };
  }
}
