/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { EventEmitter, on } from 'events';
import {
  BPMNServer,
  EXECUTION_EVENT,
  IConfiguration,
  IExecution,
  IInstanceData,
  ILogger,
} from 'bpmn-server';
import { matDataPath } from ':mat/common';
import { FilesystemWorkflowStore } from '../stores/filesystem-workflow-store.js';
import { FilesystemDataStore } from './filesystem-datastore.js';
import { FilesystemModelsDatastore } from './filesystem-models-datastore.js';
import { OrchestratorAppDelegate } from './app-delegate.js';
import { ScriptHandler } from './script-handler.js';
import { TaskManager } from './task-manager.js';
import { TaskStore } from './task-store.js';
import { PendingMessageStore } from './pending-message-store.js';
import { resumeItemNumbering } from './item-numbering.js';
import { renderWorkflowName, parseWorkflowName } from '../utils/workflow.js';
import {
  findReceiveTasksByMessageId,
  buildReceiveToSendTaskMap,
} from '../utils/bpmn-parser.js';
import {
  isTerminalExecutionStatus,
  isTerminalItemStatus,
} from '../schemas/execution.js';
import {
  markFailedInstance,
  endedOnUnrecoveredFailure,
  resolveInstanceStatus,
} from './failure-detection.js';
import type {
  WorkflowEvent,
  OrchestratorConfig,
  ExecutionInstance,
  ExecutionInstanceSummary,
  ExecutionItem,
  ExecutionItemStatus,
} from './types.js';

/**
 * Element data stored in instance data, containing input/output/error information
 * and task metadata for pilet extensions.
 */
interface ElementData {
  input?: Record<string, unknown>;
  output?: Record<string, unknown>;
  error?: string;
  /**
   * The `item.id` the `error` above belongs to.
   *
   * `error` is keyed by element, but an element can be entered more than once —
   * a boundary error event routes back upstream and the failed task runs again,
   * as a *new item with a new id*. Nothing clears the old error: for receive
   * tasks the re-entry hook that would (`serviceCalled`'s ReceiveTask branch,
   * which moves the previous attempt into `$history`) never fires, so without
   * this field the second attempt reads as failed the moment it starts, and
   * every `status === 'wait'` filter below misses the item that is actually
   * waiting — the retry's own callback then has nowhere to be delivered.
   *
   * Absent on data written before this field existed, which is read as "applies
   * to whichever item is enriched", i.e. the previous behaviour.
   */
  $errorItemId?: string;
  conditionExpression?: string;
  /** Task metadata (taskToken, engineName, extensionSlot) stored under $metadata */
  $metadata?: {
    taskToken?: string;
    engineName?: string;
    extensionSlot?: string;
    messageId?: string;
    /** For receive tasks: the element ID of the linked send task */
    linkedSendTaskId?: string;
  };
}

/**
 * WorkflowOrchestrator
 *
 * The main facade for BPMN workflow execution with event emitter for live updates.
 */
export class WorkflowOrchestrator {
  private server: BPMNServer;
  private workflowStore: FilesystemWorkflowStore;
  private dataStore: FilesystemDataStore;
  private eventBus: EventEmitter;
  private taskManager: TaskManager;
  private taskStore: TaskStore;
  private pendingMessageStore: PendingMessageStore;
  private lastChangeByInstance = new Map<string, Promise<unknown>>();

  constructor(config: OrchestratorConfig = {}) {
    const workflowStorePath =
      config.workflowStorePath || matDataPath('workflows');
    const dataStorePath = config.dataStorePath || matDataPath('data');
    const tasksStorePath = config.tasksStorePath || matDataPath('tasks');
    const taskInstancesStorePath =
      config.taskInstancesStorePath || matDataPath('task-instances');
    const pendingMessagesStorePath =
      config.pendingMessagesStorePath || matDataPath('pending-messages');

    this.workflowStore = new FilesystemWorkflowStore(workflowStorePath);
    this.dataStore = new FilesystemDataStore(dataStorePath);
    this.eventBus = new EventEmitter();
    this.taskManager = new TaskManager(tasksStorePath);
    this.taskStore = new TaskStore(taskInstancesStorePath);
    this.pendingMessageStore = new PendingMessageStore(
      pendingMessagesStorePath,
    );

    const modelsDatastore = new FilesystemModelsDatastore(this.workflowStore);

    const bpmnConfig: IConfiguration = {
      definitionsPath: workflowStorePath,
      timers: {
        forceTimersDelay: 1000,
        precision: 1000,
      },
      database: {} as any, // No database configuration needed for filesystem datastore
      apiKey: '',
      logger: console as unknown as ILogger,
      // Store and retrieve bpmn definitions from the filesystem
      definitions: () => modelsDatastore,
      // App delegate manages executing tasks and storing metadata
      appDelegate: (server) =>
        new OrchestratorAppDelegate(
          server,
          this.taskManager,
          this.taskStore,
          this.pendingMessageStore,
          this.workflowStore,
        ),
      // Datastore manages storage of workflow execution state
      dataStore: () => this.dataStore,
      // Script handler for evaluating expressions/conditions
      scriptHandler: () => new ScriptHandler(),
      // TODO: consider in-memory cache if performance demands require this
      cacheManager: () => ({
        list: () => [],
        add: () => {},
        remove: () => {},
        shutdown: () => {},
        getInstance: () => null,
      }),
    };

    this.server = new BPMNServer(bpmnConfig, undefined, { cron: false });

    // Setup event forwarding from bpmn-server
    this.server.listener.on(
      'all',
      (event: {
        event: string;
        context?: {
          instance?: IInstanceData;
          getItems?: () => Array<{ type?: string; status?: string }>;
          item?: {
            elementId?: string;
            name?: string;
            type?: string;
            status?: string;
          };
        };
      }) => {
        const instance = event.context?.instance;
        const isSaveEvent = event.event === 'process.saving';

        let eventType = event.event;
        if (isSaveEvent && instance) {
          const markedAsFailed = markFailedInstance(instance);
          if (markedAsFailed) {
            eventType = 'process.terminated';
          }
        } else if (
          event.event === 'process.end' &&
          instance &&
          event.context?.getItems &&
          endedOnUnrecoveredFailure(instance, event.context.getItems())
        ) {
          // An error no boundary catches (a User Task reporting its failure,
          // e.g. on excluding the last database) ends the run through
          // Execution.end(), which emits process.end before the save marks the
          // run failed. Listeners act on the first terminal event — the wave
          // listener would record the wave as completed — so the save's
          // process.terminated is left as the only one. The context is the
          // Execution, whose live items already hold the end event a finished
          // run reached; the stored instance.items are rewritten only by that
          // later save.
          return;
        }

        const workflowEvent: WorkflowEvent = {
          type: eventType,
          timestamp: new Date(),
          instanceId: instance?.id || '',
          data: {
            elementId: event.context?.item?.elementId,
            elementName: event.context?.item?.name,
            elementType: event.context?.item?.type,
            status: event.context?.item?.status,
            instanceData: instance?.data,
          },
        };

        // Emit to our event bus
        this.eventBus.emit('workflow.event', workflowEvent);

        // Emit specific event types
        this.eventBus.emit(eventType, workflowEvent);
      },
    );
  }

  /**
   * Start a new workflow execution.
   *
   * @param workflowId - The workflow ID
   * @param version - The workflow version
   * @param input - Input data for the workflow
   * @returns The execution instance with parsed workflowId and workflowVersion
   */
  async startWorkflow(
    workflowId: string,
    version: string,
    input: Record<string, unknown> = {},
    options?: { name?: string; tags?: string[] },
  ): Promise<ExecutionInstance> {
    const workflowName = renderWorkflowName({ workflowId, version });
    // Store original input ONLY in data.$input (not spread at root level)
    // This keeps workflow-level data namespaced under $ prefix
    // Tasks should access input via data.$input.fieldName
    const inputWithMeta: Record<string, unknown> = {
      $input: input,
    };
    // Store optional migration name in data.$name
    if (options?.name) {
      inputWithMeta.$name = options.name;
    }
    // Store optional tags in data.$tags
    if (options?.tags && options.tags.length > 0) {
      inputWithMeta.$tags = options.tags;
    }
    const execution = await this.server.engine.start(
      workflowName,
      inputWithMeta,
    );
    return await this.mapExecutionToInstance(execution);
  }

  /**
   * Get an execution instance by ID.
   *
   * @param instanceId - The instance ID
   * @returns The execution instance with parsed workflowId and workflowVersion
   */
  async getExecutionInstance(instanceId: string): Promise<ExecutionInstance> {
    const result = await this.dataStore.loadInstance(instanceId);
    const { workflowId, version: workflowVersion } = parseWorkflowName(
      result.instance.name,
    );
    const instanceData =
      (result.instance.data as Record<string, unknown>) || {};

    // Extract workflow input from $input key
    const workflowInput = instanceData.$input as
      | Record<string, unknown>
      | undefined;

    // Build receive→send task map from BPMN source for metadata inheritance
    const bpmnSource = result.instance.source as string | undefined;
    const receiveToSendMap = bpmnSource
      ? await buildReceiveToSendTaskMap(bpmnSource)
      : new Map<string, string>();

    // Map items and enrich with error data from instance data
    const { items, itemElementIds } = this.mapAndEnrichItems(
      result.items,
      instanceData,
      receiveToSendMap,
    );

    // Add synthetic items for elements with errors that are NOT in the items list
    // This handles discarded flows that had condition expression errors
    this.addErrorItemsFromInstanceData(instanceData, itemElementIds, items);

    // Extract workflow output from the end event's output
    const endEventItem = items.find(
      (item) => item.type === 'bpmn:EndEvent' && item.status === 'end',
    );
    const workflowOutput = endEventItem?.output;

    // Extract migration name from $name key
    const migrationName = instanceData.$name as string | undefined;
    // Extract migration tags from $tags key
    const migrationTags = instanceData.$tags as string[] | undefined;

    return {
      instanceId: result.instance.id,
      name: migrationName,
      tags: migrationTags,
      workflowId,
      workflowVersion,
      status: resolveInstanceStatus(result.instance),
      input: workflowInput,
      output: workflowOutput,
      data: instanceData,
      items,
      startedAt: result.instance.startedAt,
      endedAt: result.instance.endedAt,
    };
  }

  /**
   * List all execution instances.
   *
   * @param query - Optional query filters (e.g., { status: 'running' })
   * @returns Array of instance summaries with parsed workflowId and workflowVersion
   */
  async listExecutionInstances(
    query?: Record<string, unknown>,
  ): Promise<ExecutionInstanceSummary[]> {
    const instances = await this.dataStore.findInstances(query || {});
    return instances.map((instance) => {
      const { workflowId, version: workflowVersion } = parseWorkflowName(
        instance.name,
      );
      // Extract migration name and tags from instance data
      const instanceData = (instance.data as Record<string, unknown>) || {};
      const migrationName = instanceData.$name as string | undefined;
      const migrationTags = instanceData.$tags as string[] | undefined;
      return {
        instanceId: instance.id,
        name: migrationName,
        tags: migrationTags,
        workflowId,
        workflowVersion,
        status: resolveInstanceStatus(instance),
        startedAt: instance.startedAt,
        endedAt: instance.endedAt,
        parentItemId: (instance as { parentItemId?: string }).parentItemId,
      };
    });
  }

  /**
   * Terminate an execution instance.
   *
   * Sets the instance status to 'terminated' and persists to disk.
   * This prevents the workflow from advancing further. Any in-flight
   * engine tasks will complete but their callbacks will be discarded
   * since there are no waiting receive tasks to deliver to.
   *
   * No-op if the instance is already in a terminal state.
   *
   * @param instanceId - The instance ID to terminate
   */
  terminateExecutionInstance(instanceId: string): Promise<void> {
    return this.changeInstance(instanceId, () => this.terminate(instanceId));
  }

  private async terminate(instanceId: string): Promise<void> {
    const rawInstance = await this.server.dataStore.findInstance(
      { id: instanceId },
      'full',
    );

    if (!rawInstance) {
      throw new Error(`Execution instance ${instanceId} not found`);
    }

    // Already in a terminal state — nothing to do
    if (isTerminalExecutionStatus(rawInstance.status)) {
      return;
    }

    const now = new Date();
    rawInstance.status = 'terminated';
    rawInstance.endedAt = now;

    // Terminate all non-terminal items so they appear as failed on the board
    for (const item of rawInstance.items) {
      if (!isTerminalItemStatus(item.status)) {
        item.status = 'terminated';
        item.endedAt = now;
      }
    }

    await this.server.dataStore.save(rawInstance, {});

    // Emit a process.terminated event so listeners (e.g., wave listener) can react
    const event: WorkflowEvent = {
      type: 'process.terminated',
      timestamp: new Date(),
      instanceId,
      data: {},
    };
    this.eventBus.emit('workflow.event', event);

    console.log(`[Orchestrator] Terminated execution instance ${instanceId}`);
  }

  // Matches on the migrationId threaded through data.$input.migrationId — set
  // on the assessment execution, each wave execution, and propagated to nested
  // child executions. Does not terminate running executions; callers ensure a
  // terminal state first.
  async deleteExecutionInstancesForMigration(
    migrationId: string,
  ): Promise<number> {
    const query = { 'data.$input.migrationId': migrationId };
    const instances = await this.dataStore.findInstances(query);
    await this.dataStore.deleteInstances(query);
    console.log(
      `[Orchestrator] Deleted ${instances.length} execution instance(s) for migration ${migrationId}`,
    );
    return instances.length;
  }

  /**
   * Get the workflow store for direct access to workflow data.
   */
  getWorkflowStore(): FilesystemWorkflowStore {
    return this.workflowStore;
  }

  /**
   * Get the task manager for direct access to task definitions.
   */
  getTaskManager(): TaskManager {
    return this.taskManager;
  }

  /**
   * Get the task token store for direct access to task token metadata.
   */
  getTaskStore(): TaskStore {
    return this.taskStore;
  }

  /**
   * Invoke a waiting item (user task, receive task) by item ID.
   *
   * @param instanceId - The instance ID
   * @param itemId - The item ID
   * @param data - Data to pass to the item
   * @returns The updated execution instance with parsed workflowId and workflowVersion
   */
  invokeItem(
    instanceId: string,
    itemId: string,
    data: Record<string, unknown> = {},
  ): Promise<ExecutionInstance> {
    return this.changeInstance(instanceId, async () => {
      const execution = await this.server.engine.invoke(
        { id: instanceId, 'items.id': itemId },
        data,
      );
      const instance = await this.mapExecutionToInstance(execution);

      // Notify subscriptions to re-read state after async promises settle
      this.emitStateChanged(instanceId);

      return instance;
    });
  }

  /**
   * Raises a BPMN error on a waiting item, triggering boundary error events
   * or terminating the execution if no error handler is found.
   */
  raiseError(
    instanceId: string,
    itemId: string,
    errorCode: string,
    errorMessage: string,
  ): Promise<ExecutionInstance> {
    return this.changeInstance(instanceId, () =>
      this.raiseItemError(instanceId, itemId, errorCode, errorMessage),
    );
  }

  private async raiseItemError(
    instanceId: string,
    itemId: string,
    errorCode: string,
    errorMessage: string,
  ): Promise<ExecutionInstance> {
    // Use engine.invoke with a special wrapper that calls processError
    // instead of the normal signal flow. We restore the execution,
    // find the token, and call processError directly.
    const execution = await (this.server.engine as any).restore(instanceId);
    resumeItemNumbering(execution);
    // bpmn-server sets execution.process only in execute() and signalItem(),
    // and we bypass both. Without it, an error no boundary catches terminates
    // the execution and Execution.end() rejects on `this.process.end` —
    // unawaited, so it surfaces as an unhandled rejection. Set it the same
    // way signalItem() does.
    execution.process = execution.tokens.get(0).path[0].node.process;

    // Find the token for this item
    const items = execution.getItems();
    const item = items.find((i: any) => i.id === itemId);

    if (!item || item.status !== 'wait') {
      // Release the lock
      await (this.server.engine as any).release(execution);
      throw new Error(
        `Item ${itemId} not found or not in wait status in instance ${instanceId}`,
      );
    }

    // Store error in instance data
    const instanceData = execution.instance.data as Record<string, unknown>;
    const elementData =
      (instanceData[item.elementId] as Record<string, unknown>) || {};
    instanceData[item.elementId] = {
      ...elementData,
      error: errorMessage,
      // Scope the error to this attempt. A later attempt at the same element is
      // a different item, and must not inherit this failure — see ElementData.
      $errorItemId: item.id,
    };

    console.log(
      `[RaiseError] Processing error ${errorCode} on ${item.elementId}`,
    );

    // Call processError on the token — this routes to boundary error events
    // or terminates the execution if no handler is found
    await item.token.processError(errorCode, item);
    if (!item.endedAt) {
      item.endedAt = new Date();
    }

    // Finish as bpmn-server finishes a signal. processError fires no execution
    // event, and the app delegate starts the user tasks the error flow reached
    // on process.invoked. Left to process.saving, which save() does not wait
    // for, their metadata is never saved and the next change to the instance
    // starts them again with no input.
    await execution.checkEnd();
    await Promise.all(execution.promises);
    await execution.doExecutionEvent(
      execution.process,
      EXECUTION_EVENT.process_invoked,
    );
    await Promise.all(execution.promises);

    await execution.save();
    await (this.server.engine as any).release(execution);

    // Notify subscriptions of the state change
    this.emitStateChanged(instanceId);

    return await this.mapExecutionToInstance(execution);
  }

  /**
   * Raises a BPMN error on all waiting receive tasks matching a messageId.
   * Similar to deliverMessage but calls processError instead of invoking normally.
   */
  raiseMessageError(
    instanceId: string,
    messageId: string,
    errorCode: string,
    errorMessage: string,
  ): Promise<ExecutionInstance> {
    return this.changeInstance(instanceId, () =>
      this.raiseReceiveTaskErrors(
        instanceId,
        messageId,
        errorCode,
        errorMessage,
      ),
    );
  }

  private async raiseReceiveTaskErrors(
    instanceId: string,
    messageId: string,
    errorCode: string,
    errorMessage: string,
  ): Promise<ExecutionInstance> {
    // Load the BPMN source to find matching receive task element IDs
    const rawInstance = await this.server.dataStore.findInstance(
      { id: instanceId },
      'full',
    );
    const source = rawInstance.source;

    if (!source) {
      throw new Error(`No BPMN source found for instance ${instanceId}`);
    }

    const matchingElementIds = await findReceiveTasksByMessageId(
      source,
      messageId,
    );

    // Find waiting receive task items
    const instance = await this.getExecutionInstance(instanceId);
    const waitingItems = instance.items.filter(
      (item) =>
        item.type === 'bpmn:ReceiveTask' &&
        item.status === 'wait' &&
        matchingElementIds.has(item.elementId),
    );

    if (waitingItems.length === 0) {
      // No waiting items — store error in instance data for later
      const instanceData = rawInstance.data as Record<string, unknown>;
      instanceData.$error = { code: errorCode, message: errorMessage };
      rawInstance.status = 'terminated';
      await this.server.dataStore.save(rawInstance, {});
      return this.getExecutionInstance(instanceId);
    }

    // Raise error on each waiting receive task
    let lastResult: ExecutionInstance = instance;
    for (const item of waitingItems) {
      console.log(
        `[RaiseMessageError] Raising error ${errorCode} on ${item.elementId}`,
      );
      lastResult = await this.raiseItemError(
        instanceId,
        item.id,
        errorCode,
        errorMessage,
      );
    }

    return lastResult;
  }

  /**
   * Delivers a message to all matching receive tasks in an instance, resuming
   * any that are waiting and buffering the output for those not yet reached.
   */
  deliverMessage(
    instanceId: string,
    messageId: string,
    data: Record<string, unknown> = {},
  ): Promise<ExecutionInstance> {
    return this.changeInstance(instanceId, () =>
      this.deliverToReceiveTasks(instanceId, messageId, data),
    );
  }

  private async deliverToReceiveTasks(
    instanceId: string,
    messageId: string,
    data: Record<string, unknown>,
  ): Promise<ExecutionInstance> {
    // Load the raw instance data (includes BPMN source XML)
    const rawInstance = await this.server.dataStore.findInstance(
      { id: instanceId },
      'full',
    );
    const source = rawInstance.source;

    if (!source) {
      throw new Error(`No BPMN source found for instance ${instanceId}`);
    }

    // Parse the BPMN XML using bpmn-moddle to find receive task element IDs
    // with a messageRef matching the target messageId.
    const matchingElementIds = await findReceiveTasksByMessageId(
      source,
      messageId,
    );

    console.log(
      `[DeliverMessage] Instance ${instanceId}: receive tasks with messageRef '${messageId}': [${[...matchingElementIds].join(', ')}]`,
    );

    // Load the execution instance to find waiting items
    const instance = await this.getExecutionInstance(instanceId);

    if (matchingElementIds.size === 0) {
      console.warn(
        `No receive tasks found with messageRef '${messageId}' in BPMN definition`,
      );
      return instance;
    }

    const instanceData = rawInstance.data as Record<string, unknown>;

    // Find waiting receive task items whose elementId matches
    const waitingItems = instance.items.filter(
      (item) =>
        item.type === 'bpmn:ReceiveTask' &&
        item.status === 'wait' &&
        matchingElementIds.has(item.elementId),
    );

    console.log(
      `[DeliverMessage] Found ${waitingItems.length} matching waiting receive task(s)`,
    );

    if (waitingItems.length === 0) {
      // Buffer in the external PendingMessageStore so the auto-resume hook
      // can consume it when the receive task eventually enters wait.
      // This store is separate from instance data and won't be overwritten
      // when the in-memory execution (from a concurrent invokeItem) saves.
      await this.pendingMessageStore.put(instanceId, messageId, data);

      console.log(
        `[DeliverMessage] No receive tasks waiting yet for message '${messageId}' — output buffered in PendingMessageStore`,
      );

      // Schedule a delayed retry to handle the race condition where:
      // 1. The receive task enters wait AFTER we checked but BEFORE process.saving fires
      // 2. process.saving fires but the message wasn't buffered yet
      // The retry checks if the message is still pending and the receive task is now waiting.
      this.scheduleDeliveryRetry(
        instanceId,
        messageId,
        data,
        matchingElementIds,
      );

      return instance;
    }

    // Consume any stale pending message from the external store
    await this.pendingMessageStore.consume(instanceId, messageId);

    // Store output on element data for the direct invocation below
    for (const elementId of matchingElementIds) {
      const existing =
        (instanceData[elementId] as Record<string, unknown>) || {};
      instanceData[elementId] = {
        ...existing,
        output: data,
      };
    }

    // Save to disk before invoking — engine.invoke() restores from disk
    await this.server.dataStore.save(rawInstance, {});

    console.log(
      `[DeliverMessage] Pre-stored output on ${matchingElementIds.size} receive task element(s) and saved to disk`,
    );

    // Invoke each waiting receive task sequentially.
    let lastExecution: IExecution | null = null;
    for (const item of waitingItems) {
      console.log(
        `[DeliverMessage] Invoking item ${item.id} (element: ${item.elementId})`,
      );
      lastExecution = await this.server.engine.invoke(
        { id: instanceId, 'items.id': item.id },
        data,
      );
    }

    console.log(
      `[DeliverMessage] Invoked ${waitingItems.length} receive task(s) for message '${messageId}'`,
    );

    const result = await this.mapExecutionToInstance(lastExecution!);

    // Notify subscriptions to re-read state after async promises settle
    this.emitStateChanged(instanceId);

    return result;
  }

  /**
   * Emit a synthetic "state.changed" event immediately and after a short delay.
   * The delayed emission catches async work (e.g. user task invocations) that
   * settles after engine.invoke returns.
   */
  private emitStateChanged(instanceId: string): void {
    const emit = () => {
      const event: WorkflowEvent = {
        type: 'state.changed',
        timestamp: new Date(),
        instanceId,
        data: {},
      };
      this.eventBus.emit('workflow.event', event);
    };

    emit();
    setTimeout(emit, 1500);
  }

  /**
   * Schedule a delayed retry for message delivery.
   *
   * Handles the race condition where:
   * - deliverMessage finds no waiting receive tasks (execution still in progress)
   * - The message is buffered in PendingMessageStore
   * - But the auto-resume in process.saving has already fired before the buffer
   *
   * The retry waits for the concurrent execution to complete (save + unlock),
   * then checks if the message is still pending and the receive task is now waiting.
   */
  private scheduleDeliveryRetry(
    instanceId: string,
    messageId: string,
    data: Record<string, unknown>,
    matchingElementIds: Set<string>,
  ): void {
    // Retry after a short delay to allow the concurrent execution to complete
    const RETRY_DELAY_MS = 500;
    const MAX_RETRIES = 5;

    // `changeInstance` hands back the rejection of the change it ran, and a
    // timer callback has no caller to propagate to — so discarding that promise
    // with `void` turned any throw from `attemptRetry` into an unhandled
    // rejection, which Node answers by killing the backend. `attemptRetry`
    // guards its own body, but its first `await` (the pendingMessageStore read)
    // sits outside that try, so the hole is reachable. Log and leave the message
    // buffered instead: a retry that cannot run is not worth an outage.
    const retry = (attempt: number) =>
      setTimeout(() => {
        this.changeInstance(instanceId, () => attemptRetry(attempt)).catch(
          (error) =>
            console.error(
              `[DeliverMessage:Retry] Attempt ${attempt} for message '${messageId}' failed:`,
              error instanceof Error ? error.message : error,
            ),
        );
      }, RETRY_DELAY_MS);

    const attemptRetry = async (attempt: number) => {
      // Check if the message is still pending (hasn't been consumed by auto-resume)
      const stillPending = await this.pendingMessageStore.has(
        instanceId,
        messageId,
      );
      if (!stillPending) {
        console.log(
          `[DeliverMessage:Retry] Message '${messageId}' already consumed, no retry needed`,
        );
        return;
      }

      // Load the current instance state from disk
      try {
        const instance = await this.getExecutionInstance(instanceId);

        // Check if any matching receive tasks are now waiting
        const waitingItems = instance.items.filter(
          (item) =>
            item.type === 'bpmn:ReceiveTask' &&
            item.status === 'wait' &&
            matchingElementIds.has(item.elementId),
        );

        if (waitingItems.length > 0) {
          console.log(
            `[DeliverMessage:Retry] Found ${waitingItems.length} waiting receive task(s) on attempt ${attempt}, delivering message`,
          );

          // Consume the pending message
          await this.pendingMessageStore.consume(instanceId, messageId);

          // Pre-store output on receive task element data before invoking.
          // This ensures the output is namespaced under data.{elementId}.output
          // so condition expressions can access it correctly.
          // (Same as the normal deliverMessage path at lines 516-526)
          const rawInstance = await this.server.dataStore.findInstance(
            { id: instanceId },
            'full',
          );
          const instanceData = rawInstance.data as Record<string, unknown>;

          for (const elementId of matchingElementIds) {
            const existing =
              (instanceData[elementId] as Record<string, unknown>) || {};
            instanceData[elementId] = {
              ...existing,
              output: data,
            };
          }

          // Save to disk before invoking — engine.invoke() restores from disk
          await this.server.dataStore.save(rawInstance, {});

          // Invoke each waiting receive task
          for (const item of waitingItems) {
            console.log(
              `[DeliverMessage:Retry] Invoking item ${item.id} (element: ${item.elementId})`,
            );
            await this.server.engine.invoke(
              { id: instanceId, 'items.id': item.id },
              data,
            );
          }

          this.emitStateChanged(instanceId);
          return;
        }

        // Instance might have ended or the receive task hasn't been reached yet
        if (instance.status === 'end' || instance.status === 'terminated') {
          console.log(
            `[DeliverMessage:Retry] Instance ${instanceId} has ended, consuming stale message`,
          );
          await this.pendingMessageStore.consume(instanceId, messageId);
          return;
        }

        // Still no waiting receive task — retry if we haven't exceeded max retries
        if (attempt < MAX_RETRIES) {
          console.log(
            `[DeliverMessage:Retry] No waiting receive tasks on attempt ${attempt}, retrying in ${RETRY_DELAY_MS}ms`,
          );
          retry(attempt + 1);
        } else {
          console.log(
            `[DeliverMessage:Retry] Max retries (${MAX_RETRIES}) reached for message '${messageId}', message remains buffered`,
          );
        }
      } catch (error) {
        console.error(
          `[DeliverMessage:Retry] Error on attempt ${attempt}:`,
          error instanceof Error ? error.message : error,
        );
        // The instance may have been mid-save when it was read.
        if (attempt < MAX_RETRIES) {
          retry(attempt + 1);
        }
      }
    };

    retry(1);
  }

  /**
   * Runs the changes to an instance one at a time, in the order they arrive.
   * Each loads the instance, changes it and saves it, so two at once would
   * lose one of the changes. A change waits for the one before it, so an
   * engine task must never wait for its own callback, and a termination waits
   * for a change already running.
   */
  private changeInstance<T>(
    instanceId: string,
    change: () => Promise<T>,
  ): Promise<T> {
    const result = (
      this.lastChangeByInstance.get(instanceId) ?? Promise.resolve()
    ).then(change);
    const settled = result.catch(() => undefined);
    this.lastChangeByInstance.set(instanceId, settled);
    void settled.then(() => {
      if (this.lastChangeByInstance.get(instanceId) === settled) {
        this.lastChangeByInstance.delete(instanceId);
      }
    });
    return result;
  }

  /**
   * Map a bpmn-server IExecution to our ExecutionInstance type.
   */
  private async mapExecutionToInstance(
    execution: IExecution,
  ): Promise<ExecutionInstance> {
    const { workflowId, version: workflowVersion } = parseWorkflowName(
      execution.instance.name,
    );
    const instanceData =
      (execution.instance.data as Record<string, unknown>) || {};

    // Extract workflow input from $input key
    const workflowInput = instanceData.$input as
      | Record<string, unknown>
      | undefined;

    // Build receive→send task map from BPMN source for metadata inheritance
    const bpmnSource = execution.instance.source as string | undefined;
    const receiveToSendMap = bpmnSource
      ? await buildReceiveToSendTaskMap(bpmnSource)
      : new Map<string, string>();

    // Map items and enrich with error data from instance data
    const { items, itemElementIds } = this.mapAndEnrichItems(
      execution.instance.items || [],
      instanceData,
      receiveToSendMap,
    );

    // Add synthetic items for elements with errors that are NOT in the items list
    // This handles discarded flows that had condition expression errors
    this.addErrorItemsFromInstanceData(instanceData, itemElementIds, items);

    // Extract workflow output from the end event's output
    const endEventItem = items.find(
      (item) => item.type === 'bpmn:EndEvent' && item.status === 'end',
    );
    const workflowOutput = endEventItem?.output;

    // Extract migration name from $name key
    const migrationName = instanceData.$name as string | undefined;
    // Extract migration tags from $tags key
    const migrationTags = instanceData.$tags as string[] | undefined;

    return {
      instanceId: execution.instance.id,
      name: migrationName,
      tags: migrationTags,
      workflowId,
      workflowVersion,
      status: resolveInstanceStatus(execution.instance),
      input: workflowInput,
      output: workflowOutput,
      data: instanceData,
      items,
      startedAt: execution.instance.startedAt,
      endedAt: execution.instance.endedAt,
    };
  }

  /**
   * The current attempt at each element: its last item by `startedAt`, falling
   * back to item order, which is creation order.
   *
   * Used to decide whether an element's recorded error still describes where
   * the element *is*. A task that failed and was retried keeps both items, and
   * only the newer one says anything about the run's present state.
   */
  private findLatestItemPerElement(
    rawItems: Array<{ id: string; elementId: string; startedAt?: Date }>,
  ): Map<string, string> {
    const latest = new Map<string, { id: string; startedAt: number }>();

    for (const item of rawItems) {
      const startedAt = item.startedAt ? new Date(item.startedAt).getTime() : 0;
      const current = latest.get(item.elementId);
      // `>=` so a later item wins a tie, matching creation order.
      if (!current || startedAt >= current.startedAt) {
        latest.set(item.elementId, { id: item.id, startedAt });
      }
    }

    return new Map([...latest].map(([elementId, { id }]) => [elementId, id]));
  }

  /**
   * Map bpmn-server items to ExecutionItems and enrich with error data from instance data.
   * Returns both the mapped items and a set of element IDs for deduplication.
   */
  private mapAndEnrichItems(
    rawItems: Array<{
      id: string;
      elementId: string;
      name?: string;
      type: string;
      status: string;
      startedAt?: Date;
      endedAt?: Date;
      input?: Record<string, unknown>;
      output?: Record<string, unknown>;
    }>,
    instanceData: Record<string, unknown>,
    receiveToSendMap: Map<string, string> = new Map(),
  ): { items: ExecutionItem[]; itemElementIds: Set<string> } {
    const itemElementIds = new Set<string>();
    const latestItemIdByElement = this.findLatestItemPerElement(rawItems);

    const items = rawItems.map((item) => {
      itemElementIds.add(item.elementId);

      const executionItem: ExecutionItem = {
        id: item.id,
        elementId: item.elementId,
        name: item.name,
        type: item.type,
        status: item.status as ExecutionItemStatus,
        startedAt: item.startedAt,
        endedAt: item.endedAt,
        input: item.input,
        output: item.output,
      };

      // Enrich with data from instance.data[elementId] if available
      const elementData = instanceData[item.elementId] as
        | ElementData
        | undefined;
      if (elementData) {
        if (elementData.input) {
          executionItem.input = elementData.input;
        }
        // Use element data output if available. For send tasks, elementData.output
        // is null (clearing the bpmn-server internal output like { status, taskToken }).
        // For receive tasks, it's the callback payload.
        if ('output' in elementData) {
          executionItem.output = elementData.output ?? undefined;
        }
        // The error belongs to the attempt that raised it, not to the element.
        // Two things follow, and they are separate on purpose:
        //  - the message stays with the item that failed, so a re-entered task
        //    starts clean and the `status === 'wait'` filters can find it;
        //  - the status is only overridden while that attempt is still the
        //    element's current one, so a superseded attempt keeps its message in
        //    its own card but stops reporting the element as failed once the
        //    retry is under way.
        // `$errorItemId` absent means the data predates it: apply as before.
        const errorItemId = elementData.$errorItemId;
        if (
          elementData.error &&
          (errorItemId === undefined || errorItemId === item.id)
        ) {
          executionItem.error = elementData.error;
          if (
            errorItemId === undefined ||
            latestItemIdByElement.get(item.elementId) === item.id
          ) {
            executionItem.status = 'error';
          }
        }
        // Extract task metadata from $metadata namespace
        if (elementData.$metadata) {
          if (elementData.$metadata.taskToken) {
            executionItem.taskToken = elementData.$metadata.taskToken;
          }
          if (elementData.$metadata.engineName) {
            executionItem.engineName = elementData.$metadata.engineName;
          }
          if (elementData.$metadata.extensionSlot) {
            executionItem.extensionSlot = elementData.$metadata.extensionSlot;
          }
        }
      }

      // For receive tasks without metadata, inherit from the linked send task.
      // Use the receiveToSendMap (built from BPMN XML) to find the exact
      // send task element ID linked to this receive task via shared messageRef.
      if (
        item.type === 'bpmn:ReceiveTask' &&
        !executionItem.engineName &&
        !executionItem.extensionSlot
      ) {
        const linkedSendTaskId = receiveToSendMap.get(item.elementId);
        if (linkedSendTaskId) {
          const sendTaskData = instanceData[linkedSendTaskId] as
            | ElementData
            | undefined;
          if (sendTaskData?.$metadata) {
            executionItem.taskToken =
              executionItem.taskToken || sendTaskData.$metadata.taskToken;
            executionItem.engineName =
              executionItem.engineName || sendTaskData.$metadata.engineName;
            executionItem.extensionSlot =
              executionItem.extensionSlot ||
              sendTaskData.$metadata.extensionSlot;
          }
        }
      }

      // For CallActivity elements, extract child execution metadata
      if (item.type === 'bpmn:CallActivity' && elementData?.$metadata) {
        const metadata = elementData.$metadata as Record<string, unknown>;
        if (metadata.childInstanceId) {
          executionItem.childInstanceId = metadata.childInstanceId as string;
        }
        if (metadata.calledWorkflowId) {
          executionItem.calledWorkflowId = metadata.calledWorkflowId as string;
        }
        if (metadata.calledWorkflowVersion) {
          executionItem.calledWorkflowVersion =
            metadata.calledWorkflowVersion as string;
        }
        if (metadata.calledWorkflowName) {
          executionItem.calledWorkflowName =
            metadata.calledWorkflowName as string;
        }
      }

      return executionItem;
    });

    return { items, itemElementIds };
  }

  /**
   * Add synthetic execution items for elements that have errors in instance data
   * but are not in the items list (e.g., discarded flows with condition errors).
   */
  private addErrorItemsFromInstanceData(
    instanceData: Record<string, unknown>,
    existingElementIds: Set<string>,
    items: ExecutionItem[],
  ): void {
    for (const [elementId, data] of Object.entries(instanceData)) {
      // Skip special keys (prefixed with $) and elements already in items list
      if (elementId.startsWith('$') || existingElementIds.has(elementId)) {
        continue;
      }

      const elementData = data as ElementData | null;
      if (elementData?.error) {
        // Create a synthetic item for this errored element
        items.push({
          id: `error-${elementId}`,
          elementId,
          name: undefined,
          // Assume it's a SequenceFlow if it has conditionExpression
          type: elementData.conditionExpression
            ? 'bpmn:SequenceFlow'
            : 'unknown',
          status: 'error',
          startedAt: undefined,
          endedAt: undefined,
          input: undefined,
          output: undefined,
          error: elementData.error,
        });
      }
    }
  }

  /**
   * Subscribe to all workflow events as an async iterator.
   * Automatically cleans up when the signal is aborted.
   *
   * @param signal - AbortSignal to cancel the subscription
   * @yields WorkflowEvent objects
   *
   * @example
   * ```typescript
   * const controller = new AbortController();
   * for await (const event of orchestrator.subscribeToAllEvents(controller.signal)) {
   *   console.log('Event:', event.type, event.instanceId);
   * }
   * ```
   */
  async *subscribeToAllEvents(
    signal?: AbortSignal,
  ): AsyncGenerator<WorkflowEvent> {
    for await (const [event] of on(this.eventBus, 'workflow.event', {
      signal,
    })) {
      yield event as WorkflowEvent;
    }
  }

  /**
   * Subscribe to events for a specific instance as an async iterator.
   * Filters events from subscribeToAllEvents to only yield events for the specified instance.
   * Does not terminate when the instance ends.
   *
   * @param instanceId - The instance ID to filter by
   * @param signal - AbortSignal to cancel the subscription
   * @yields WorkflowEvent objects for the specified instance
   *
   * @example
   * ```typescript
   * const controller = new AbortController();
   * for await (const event of orchestrator.subscribeToInstance('instance-123', controller.signal)) {
   *   console.log('Event:', event.type);
   * }
   * ```
   */
  async *subscribeToInstance(
    instanceId: string,
    signal?: AbortSignal,
  ): AsyncGenerator<WorkflowEvent> {
    for await (const event of this.subscribeToAllEvents(signal)) {
      // Filter to only this instance's events
      if (event.instanceId !== instanceId) {
        continue;
      }

      yield event;
    }
  }
}
