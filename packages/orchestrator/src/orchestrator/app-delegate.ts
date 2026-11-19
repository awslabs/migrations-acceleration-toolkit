/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import {
  DefaultAppDelegate,
  IExecution,
  IItem,
  IServiceProvider,
  IBPMNServer,
} from 'bpmn-server';
import { resumeItemNumbering } from './item-numbering.js';
import { TaskManager } from './task-manager.js';
import { TaskStore } from './task-store.js';
import { PendingMessageStore } from './pending-message-store.js';
import { FilesystemWorkflowStore } from '../stores/filesystem-workflow-store.js';
import { invokeSyncTask, TaskInvocationError } from './tasks/sync.js';
import { invokeAsyncTask } from './tasks/async.js';
import { coerceInputToSchema } from '../utils/schema-coerce.js';
import { parseWorkflowName } from '../utils/workflow.js';
import {
  getCalledWorkflowRef,
  validateRecursion,
  buildRecursionMetadata,
  extractChildOutput,
} from '../utils/call-activity.js';
import { networkInterfaces } from 'os';
import { BACKEND_PORT, MAT_PROXY_MODE } from ':mat/common';

/**
 * Resolve the hostname an engine container should call back to reach the
 * backend. Callbacks originate from an engine container, so this must be an
 * address routable *from that container* — different from DOCKER_HOST_ADDRESS,
 * which is how the backend reaches OUT to an engine.
 *
 * - An explicit `MAT_CALLBACK_HOST` always wins (AWS/compose deployments set it).
 * - In `traefik-process` mode the backend runs inside the dev container while
 *   engine containers run on the *host* Docker daemon (docker-outside-of-docker).
 *   The dev container publishes only the unified proxy port to the host, so the
 *   backend is NOT reachable at `host.docker.internal:2022` from an engine. Both
 *   the dev container and the engine containers sit on the host's default bridge
 *   network, though, so the engine can reach the backend directly at the dev
 *   container's own bridge IP. Use that.
 * - Otherwise fall back to `host.docker.internal` (the original behavior).
 */
function resolveCallbackHost(): string {
  if (process.env.MAT_CALLBACK_HOST) {
    return process.env.MAT_CALLBACK_HOST;
  }
  if (MAT_PROXY_MODE === 'traefik-process') {
    const bridgeIp = firstNonInternalIPv4();
    if (bridgeIp) {
      return bridgeIp;
    }
  }
  return 'host.docker.internal';
}

/** First non-internal IPv4 address of this process's host (the bridge IP). */
function firstNonInternalIPv4(): string | undefined {
  for (const addrs of Object.values(networkInterfaces())) {
    for (const addr of addrs ?? []) {
      if (addr.family === 'IPv4' && !addr.internal) {
        return addr.address;
      }
    }
  }
  return undefined;
}

const CALLBACK_HOST = resolveCallbackHost();

/**
 * Reads the `mat:labelKey` attribute off an item's BPMN element.
 *
 * The attribute names an i18n key in the supplying engine's own namespace, which
 * lets the UI render a localised task label instead of the English BPMN `name`.
 * It is not part of any moddle descriptor, so bpmn-moddle parks it in `$attrs`
 * under its literal prefixed name.
 */
function getLabelKey(item: IItem): string | undefined {
  const attrs = (
    item.element as unknown as { def?: { $attrs?: Record<string, string> } }
  )?.def?.$attrs;
  return attrs?.['mat:labelKey'];
}

/**
 * Output mapping configuration from BPMN
 */
interface OutputMapping {
  /** Output field name from task output */
  name: string;
  /** Target top-level key in data */
  target: string;
}

/**
 * OrchestratorAppDelegate handles execution of tasks
 */
export class OrchestratorAppDelegate extends DefaultAppDelegate {
  private taskManager: TaskManager;
  private taskStore: TaskStore;
  private pendingMessageStore: PendingMessageStore;
  private workflowStore: FilesystemWorkflowStore;

  /**
   * Tracks child executions started by CallActivity.
   * Maps parentItemId → child execution, so we can extract child output
   * when the parent's CallActivity item ends.
   */
  private childExecutionMap = new Map<string, IExecution>();

  /**
   * Tracks parent executions for CallActivity child workflows.
   * Maps parentItemId → parent execution, so we can store child output
   * on the parent's instance data when the child completes.
   */
  private parentExecutionMap = new Map<string, IExecution>();

  /** Cache of workflow inputSchemas for synchronous coercion in executionStarted. */
  private inputSchemaCache = new Map<string, Record<string, unknown>>();

  constructor(
    server: IBPMNServer,
    taskManager: TaskManager,
    taskStore: TaskStore,
    pendingMessageStore: PendingMessageStore,
    workflowStore: FilesystemWorkflowStore,
  ) {
    super(server);
    this.taskManager = taskManager;
    this.taskStore = taskStore;
    this.pendingMessageStore = pendingMessageStore;
    this.workflowStore = workflowStore;
  }

  /**
   * Called when any execution starts (including child workflows).
   *
   * Note: bpmn-server calls this BEFORE instance.data is set, so data
   * manipulation is deferred to the process.start event in executionEvent().
   *
   * For parent executions: tracks in parentExecutionMap.
   * For child executions: registers a process.end listener to store
   * child output on the parent and persist it to disk.
   */
  override async executionStarted(execution: IExecution): Promise<void> {
    resumeItemNumbering(execution);
    const parentItemId = (execution.instance as any).parentItemId;

    if (!parentItemId) {
      // Track parent executions so child workflows can find them
      this.parentExecutionMap.set(execution.instance.id, execution);
      return;
    }

    // Child workflow started by a CallActivity
    this.childExecutionMap.set(parentItemId, execution);

    // Store childInstanceId on the parent's CallActivity metadata immediately
    const childInstanceId = execution.instance.id;
    const parentExec = this.findParentExecutionForItem(parentItemId);
    if (parentExec) {
      const parentItems = parentExec.getItems() as IItem[];
      const callActivityItem = parentItems.find(
        (i: IItem) => i.id === parentItemId,
      );
      if (callActivityItem) {
        const parentData = parentExec.instance.data as Record<string, unknown>;
        const elementData = parentData[callActivityItem.elementId] as
          | Record<string, unknown>
          | undefined;
        if (elementData?.$metadata) {
          (elementData.$metadata as Record<string, unknown>).childInstanceId =
            childInstanceId;
        }
      }
    }

    // $input wrapping and coercion happen in executionEvent() on process.start.

    // Register process.end listener to capture child output.
    // The listener is shared, so we filter by childInstanceId.
    const self = this;
    const listener = (execution as any).listener;
    if (listener) {
      listener.on(
        'process.end',
        async function onChildProcessEnd({
          context: childCtx,
        }: {
          context: IExecution;
        }) {
          // Only handle this specific child execution
          if (childCtx.instance.id !== childInstanceId) return;

          const parentExec = self.findParentExecutionForItem(parentItemId);
          if (!parentExec) return;

          const childData =
            (childCtx.instance.data as Record<string, unknown>) || {};
          const output = extractChildOutput(childData);

          const parentItems = parentExec.getItems() as IItem[];
          const callActivityItem = parentItems.find(
            (i: IItem) => i.id === parentItemId,
          );

          if (!callActivityItem) return;

          const elementId = callActivityItem.elementId;
          const parentData = parentExec.instance.data as Record<
            string,
            unknown
          >;

          // Skip if already stored
          const existingData = parentData[elementId] as
            | Record<string, unknown>
            | undefined;
          if (existingData?.output && existingData?.$metadata) return;

          const ref = getCalledWorkflowRef(callActivityItem);

          const updatedElementData = {
            ...(existingData || {}),
            input:
              (existingData?.input as Record<string, unknown>) ||
              ((callActivityItem as any).input as Record<string, unknown>) ||
              {},
            output,
            $metadata: {
              calledWorkflowId: ref?.workflowId || null,
              calledWorkflowVersion: ref?.version || null,
              calledWorkflowName:
                (callActivityItem.element as any)?.def?.calledElement || null,
              childInstanceId: childCtx.instance.id || null,
            },
          };

          // Store on in-memory parent (works for synchronous children)
          parentData[elementId] = updatedElementData;

          console.log(
            `[CallActivity] ${elementId}: stored child output on parent (childInstanceId=${childCtx.instance.id})`,
          );

          // Also persist to the parent's saved state on disk so that when
          // engine.invoke() restores the parent (for async children), the
          // output is already available for downstream expression evaluation.
          // This is safe because executionEnded() is not awaited, so this
          // listener completes before engine.invoke starts.
          try {
            const parentInstanceId = parentExec.instance.id;
            const savedState = await self.server.dataStore.findInstance(
              { id: parentInstanceId },
              {},
            );
            if (savedState) {
              const savedData = savedState.data as Record<string, unknown>;
              if (savedData) {
                savedData[elementId] = updatedElementData;
                await self.server.dataStore.save(savedState, {});
                console.log(
                  `[CallActivity] ${elementId}: persisted child output to disk`,
                );
              }
            }
          } catch (err) {
            console.warn(
              `[CallActivity] Failed to persist child output:`,
              err instanceof Error ? err.message : err,
            );
          }

          self.childExecutionMap.delete(parentItemId);
        },
      );
    }

    console.log(
      `[CallActivity] Child execution ${execution.instance.id} started for parent item ${parentItemId}`,
    );
  }

  /**
   * Find the parent execution that contains an item with the given ID.
   */
  private findParentExecutionForItem(itemId: string): IExecution | null {
    for (const execution of this.parentExecutionMap.values()) {
      const items = execution.getItems() as IItem[];
      if (items.some((i: IItem) => i.id === itemId)) {
        return execution;
      }
    }
    return null;
  }

  /**
   * Build a fully-qualified activity id for a task by walking the CallActivity
   * ancestry. Returns `Activity_parent/.../Activity_grandparent/Activity_self`
   * so that sibling sub-workflows (which may reuse the same element ids) can't
   * collide. For top-level tasks this is just the bare element id.
   */
  private buildCompoundActivityId(
    context: IExecution,
    selfElementId: string,
  ): string {
    const segments: string[] = [selfElementId];

    let cursor: IExecution | undefined = context;
    const visited = new Set<string>();

    while (cursor) {
      const parentItemId = (cursor.instance as any).parentItemId as
        | string
        | undefined;
      if (!parentItemId || visited.has(parentItemId)) break;
      visited.add(parentItemId);

      const parentExec = this.findParentExecutionForItem(parentItemId);
      if (!parentExec) break;

      const parentItem = (parentExec.getItems() as IItem[]).find(
        (i) => i.id === parentItemId,
      );
      if (!parentItem) break;

      segments.unshift(parentItem.elementId);
      cursor = parentExec;
    }

    return segments.join('/');
  }

  /**
   * Provides a dynamic service provider that routes all calls to engine tasks.
   *
   * bpmn-server calls: servicesProvider[serviceName](input, context)
   * Our Proxy intercepts [serviceName] and invokes the corresponding engine task.
   */
  override async getServicesProvider(
    _execution: IExecution,
  ): Promise<IServiceProvider> {
    const taskManager = this.taskManager;
    const self = this;

    // Use Proxy to intercept any service name lookup
    return new Proxy({} as IServiceProvider, {
      get: (_target, serviceName: string | symbol) => {
        // Return undefined for 'then' to indicate this is not a thenable
        if (serviceName === 'then') {
          return undefined;
        }

        // Skip symbols
        if (typeof serviceName === 'symbol') {
          return undefined;
        }

        return (input: Record<string, unknown>, context: IExecution) =>
          self.invokeServiceTask(serviceName, input, context, taskManager);
      },
    });
  }

  /** Dispatches a service call to the appropriate sync or async handler. */
  private async invokeServiceTask(
    serviceName: string,
    input: Record<string, unknown>,
    context: IExecution,
    taskManager: TaskManager,
  ): Promise<Record<string, unknown>> {
    const item = context.item as IItem;
    const taskId = item.elementId;

    const returnError = (errorMessage: string) => {
      console.error(`[ServiceTask] Error in ${serviceName}:`, errorMessage);
      item.data = {
        [taskId]: { input, output: null, error: errorMessage },
      };
      item.endedAt = new Date();
      return { bpmnError: 'SERVICE_ERROR', errorMessage };
    };

    const task = await taskManager.getTask(serviceName);
    if (!task) {
      return returnError(`Task ${serviceName} not found in registry.`);
    }

    // Coerce string input values to match the task's input schema types.
    // BPMN plain-text ($body) input parameters are always strings, but the
    // engine task may expect numbers, booleans, or integers.
    const coercedInput = coerceInputToSchema(input, task.inputSchema);

    if (task.type === 'sync') {
      return this.invokeSyncServiceTask(
        task,
        serviceName,
        coercedInput,
        context,
        item,
        returnError,
      );
    } else if (task.type === 'async') {
      return this.invokeAsyncServiceTask(
        task,
        serviceName,
        coercedInput,
        context,
        item,
        returnError,
      );
    } else {
      return returnError(
        `Task ${serviceName} is of type '${task.type}', but only 'sync' and 'async' tasks are supported.`,
      );
    }
  }

  /**
   * Preserve previous iteration data in a $history array when a task is re-entered.
   * Returns the history array (possibly empty) and the existing element data.
   */
  private preserveHistory(
    instanceData: Record<string, unknown>,
    elementId: string,
  ): { history: unknown[]; existingData: Record<string, unknown> | undefined } {
    const existingData = instanceData[elementId] as
      | Record<string, unknown>
      | undefined;
    const history = ((existingData?.$history as unknown[]) || []).slice();

    if (existingData?.$metadata) {
      // Push the previous iteration (excluding $history itself) to the history array
      const { $history: _h, ...previousIteration } = existingData;
      history.push(previousIteration);
    }

    return { history, existingData };
  }

  /** Invokes a synchronous engine task and stores the result in item data. */
  private async invokeSyncServiceTask(
    task: Awaited<ReturnType<TaskManager['getTask']>> & {},
    serviceName: string,
    input: Record<string, unknown>,
    context: IExecution,
    item: IItem,
    returnError: (msg: string) => Record<string, unknown>,
  ): Promise<Record<string, unknown>> {
    const taskId = item.elementId;
    const instanceData = context.instance.data as Record<string, unknown>;

    // Preserve previous iteration data if re-entering this task
    const { history } = this.preserveHistory(instanceData, taskId);

    // Extract migrationId and waveId from workflow $input for task context
    const $input = instanceData.$input as Record<string, unknown> | undefined;
    const migrationId = requireMigrationId($input, context.instance.id);
    const waveId = $input?.waveId as string | undefined;

    // Create a UUID task token with metadata in the store
    const taskToken = await this.taskStore.create({
      name: (item as any).name || item.elementId,
      labelKey: getLabelKey(item),
      type: 'sync',
      instanceId: context.instance.id,
      migrationId,
      waveId,
      migrationName: instanceData.$name as string | undefined,
      itemId: item.id,
      taskDefinitionName: task.name,
      engineName: task.engineName,
      extensionSlot: task.extensionSlot,
    });

    const activityId = this.buildCompoundActivityId(context, taskId);

    let output: Record<string, unknown>;
    try {
      output = await invokeSyncTask(
        task,
        input,
        taskToken,
        context.instance.id,
        activityId,
        migrationId,
        waveId,
      );
    } catch (error) {
      const errorMessage =
        error instanceof TaskInvocationError
          ? `${error.message} (${error.code})`
          : error instanceof Error
            ? error.message
            : String(error);

      // Mark the token as failed
      await this.taskStore.markFailed(taskToken, errorMessage).catch(() => {});
      return returnError(errorMessage);
    }

    // Mark the token as completed
    await this.taskStore.markCompleted(taskToken).catch(() => {});

    item.data = {
      [taskId]: {
        input,
        output,
        $metadata: {
          taskToken,
          engineName: task.engineName,
          extensionSlot: task.extensionSlot,
        },
        ...(history.length > 0 ? { $history: history } : {}),
      },
    };

    this.applyOutputMappings(item, output, context);
    return output;
  }

  /** Invokes an asynchronous engine task via callback and stores metadata in item data. */
  private async invokeAsyncServiceTask(
    task: Awaited<ReturnType<TaskManager['getTask']>> & {},
    serviceName: string,
    input: Record<string, unknown>,
    context: IExecution,
    item: IItem,
    returnError: (msg: string) => Record<string, unknown>,
  ): Promise<Record<string, unknown>> {
    const taskId = item.elementId;
    const instanceData = context.instance.data as Record<string, unknown>;

    // Preserve previous iteration data if re-entering this task
    const { history } = this.preserveHistory(instanceData, taskId);

    // Get the BPMN message definition ID from the send task's messageRef
    const messageRefObj = (item.element as any)?.def?.messageRef;
    const messageId: string | undefined = messageRefObj?.id;

    if (!messageId) {
      return returnError(
        `Send task ${taskId} has no messageRef. Ensure a message definition is linked to this send task.`,
      );
    }

    // Extract migrationId and waveId from workflow $input for task context
    const $input = instanceData.$input as Record<string, unknown> | undefined;
    const migrationId = requireMigrationId($input, context.instance.id);
    const waveId = $input?.waveId as string | undefined;

    // Create a UUID task token with metadata in the store
    const taskToken = await this.taskStore.create({
      name: (item as any).name || item.elementId,
      labelKey: getLabelKey(item),
      type: 'async',
      instanceId: context.instance.id,
      migrationId,
      waveId,
      migrationName: instanceData.$name as string | undefined,
      itemId: item.id,
      messageId,
      taskDefinitionName: task.name,
      engineName: task.engineName,
      extensionSlot: task.extensionSlot,
    });

    // Build callback URL
    const callbackUrl = `http://${CALLBACK_HOST}:${BACKEND_PORT}/api/migrations.asyncTaskCallback`;

    try {
      await invokeAsyncTask(
        task,
        input,
        taskToken,
        context.instance.id,
        callbackUrl,
        this.buildCompoundActivityId(context, taskId),
        migrationId,
        waveId,
      );
    } catch (error) {
      const errorMessage =
        error instanceof TaskInvocationError
          ? `${error.message} (${error.code})`
          : error instanceof Error
            ? error.message
            : String(error);

      // Mark the token as failed
      await this.taskStore.markFailed(taskToken, errorMessage).catch(() => {});
      return returnError(errorMessage);
    }

    item.data = {
      [taskId]: {
        input,
        output: null,
        $metadata: {
          taskToken,
          engineName: task.engineName,
          extensionSlot: task.extensionSlot,
          messageId,
        },
        ...(history.length > 0 ? { $history: history } : {}),
      },
    };

    console.log(
      `[AsyncTask] Send task ${taskId} initiated (messageId: ${messageId}), waiting for callback`,
    );

    return { status: 'pending', taskToken };
  }

  /** Handles receive tasks, CallActivity elements, and other non-service elements. */
  override async serviceCalled(
    input: Record<string, unknown>,
    context: IExecution,
    item: IItem,
  ): Promise<void> {
    const elementType = (item.element as any)?.type;

    // Handle CallActivity elements — prepare input, metadata, and recursion tracking.
    // bpmn-server's CallActivity.start() will call engine.start() after this returns.
    if (elementType === 'bpmn:CallActivity') {
      await this.handleCallActivityStart(item, context);
      return;
    }

    if (elementType === 'bpmn:ReceiveTask') {
      const receiveTaskId = item.elementId;
      const instanceData = context.instance.data as Record<string, unknown>;

      const sendTaskElementId = (item.element as any)?.def?.implementation;

      let taskToken: string | undefined;
      let engineName: string | undefined;
      let extensionSlot: string | undefined;

      if (sendTaskElementId && instanceData[sendTaskElementId]) {
        const sendTaskData = instanceData[sendTaskElementId] as Record<
          string,
          unknown
        >;
        const sendMetadata = sendTaskData.$metadata as
          | Record<string, string>
          | undefined;
        if (sendMetadata) {
          taskToken = sendMetadata.taskToken;
          engineName = sendMetadata.engineName;
          extensionSlot = sendMetadata.extensionSlot;
        }
      }

      const { history } = this.preserveHistory(instanceData, receiveTaskId);

      const newElementData = {
        input: null,
        output: null,
        $metadata: {
          taskToken,
          engineName,
          extensionSlot,
          linkedSendTaskId: sendTaskElementId,
          itemId: item.id,
        },
        ...(history.length > 0 ? { $history: history } : {}),
      };

      item.data = {
        [receiveTaskId]: newElementData,
      };

      // Also write to instanceData so the auto-resume hook sees cleared output
      instanceData[receiveTaskId] = newElementData;

      (item as any).wait = true;
      return;
    }

    // For other element types, let bpmn-server handle normally
    // (sync and async tasks are handled by getServicesProvider)
  }

  /**
   * Handles various execution events:
   * - process.start: Wraps child workflow input in $input and coerces types
   * - 'end' (node_end) for user tasks: Synchronously stores callback output
   *   on instance.data[elementId].output so downstream BPMN expressions like
   *   `data.<userTaskId>.output.x` resolve before the next node enters.
   * - process.wait/process.invoked/process.saving: Auto-resumes receive tasks,
   *   invokes user tasks, stores completion output (fallback for receive tasks
   *   and any deferred handling).
   */
  override async executionEvent(
    context: IExecution,
    event: string,
  ): Promise<void> {
    // Handle process.start: wrap child workflow input in $input.
    // Fires after instance.data is set and before nodes execute.
    if (event === 'process.start') {
      this.handleChildInputWrapping(context);
      return;
    }

    // Synchronous user-task end handler. Fires immediately as the user task
    // transitions to status 'end' and before downstream nodes execute their
    // input/output mappings. Sets instance.data[elementId].output so BPMN
    // scripts in subsequent nodes can read it.
    if (event === 'end') {
      const item = (context as IExecution & { item?: IItem }).item;
      if (item && item.type === 'bpmn:UserTask') {
        this.storeUserTaskOutput(item, context);
      }
      return;
    }

    // CallActivity child output is stored via the process.end listener
    // registered in executionStarted().

    if (
      event !== 'process.wait' &&
      event !== 'process.invoked' &&
      event !== 'process.saving'
    ) {
      return;
    }

    const items: IItem[] = context.getItems();
    const instanceData = context.instance.data as Record<string, unknown>;

    for (const item of items) {
      // Auto-resume receive tasks that have a pending message from an early callback.
      // Checks the external PendingMessageStore which is separate from instance data
      // and therefore immune to being overwritten by concurrent execution saves.
      if (item.type === 'bpmn:ReceiveTask' && item.status === 'wait') {
        // Resolve messageId from the linked send task's metadata
        const sendTaskElementId = (item.element as any)?.def?.implementation;
        let messageId: string | undefined;

        if (sendTaskElementId) {
          const sendTaskData = instanceData[sendTaskElementId] as
            | Record<string, unknown>
            | undefined;
          const sendMetadata = sendTaskData?.$metadata as
            | Record<string, string>
            | undefined;
          messageId = sendMetadata?.messageId;
        }

        // Fall back to the receive task's own messageRef
        if (!messageId) {
          const messageRefObj = (item.element as any)?.def?.messageRef;
          messageId = messageRefObj?.id;
        }

        if (!messageId) continue;

        // Check the external PendingMessageStore for a buffered message.
        // This handles the race condition where a fast async callback arrived
        // before the receive task entered wait state.
        // consume() is atomic — returns data only once, subsequent calls return null.
        const pendingOutput = await this.pendingMessageStore.consume(
          context.instance.id,
          messageId,
        );

        if (pendingOutput != null) {
          console.log(
            `[AutoResume] Receive task ${item.elementId} found pending message '${messageId}' in PendingMessageStore, signaling token`,
          );

          // Store the output on the receive task's element data so downstream
          // condition expressions can access data.{elementId}.output
          const existingElementData =
            (instanceData[item.elementId] as Record<string, unknown>) || {};
          instanceData[item.elementId] = {
            ...existingElementData,
            output: pendingOutput,
          };

          // Apply output mappings from the receive task to top-level data keys
          this.applyOutputMappings(item, pendingOutput, context);

          const signalAndCheck = async () => {
            await item.token.signal(pendingOutput);
            const execution = context as IExecution & {
              checkEnd?: () => Promise<void>;
            };
            await execution.checkEnd?.();

            // After the signal chain completes, new items may have been created
            // (e.g. the workflow progressed through gateways to new user tasks).
            // Re-run executionEvent to process those new waiting items.
            await this.executionEvent(context, event);
          };

          context.promises.push(signalAndCheck());
        }
      }

      // Invoke engine for user tasks that just entered wait and haven't been invoked yet.
      // Push to execution.promises so the async work completes before save().
      if (item.type === 'bpmn:UserTask' && item.status === 'wait') {
        const elementData = instanceData[item.elementId] as
          | Record<string, unknown>
          | undefined;

        // Skip if already invoked for THIS item (has $metadata with matching itemId).
        // When a task loops back (e.g. after rejection), a new item.id is created
        // but the element data still has old $metadata from the previous invocation.
        // We must check that the $metadata.itemId matches the current item.id.
        const existingMetadata = elementData?.$metadata as
          | Record<string, string>
          | undefined;

        if (existingMetadata?.itemId === item.id) continue;

        const implementation = (item.element as any)?.def?.implementation;
        if (!implementation) continue;

        const invokeUserTask = async () => {
          const task = await this.taskManager.getTask(implementation);
          if (!task || task.type !== 'user') return;

          // Extract migrationId and waveId from workflow $input for task context
          const $inputData = instanceData.$input as
            | Record<string, unknown>
            | undefined;
          const userTaskMigrationId = requireMigrationId(
            $inputData,
            context.instance.id,
          );
          const userTaskWaveId = $inputData?.waveId as string | undefined;

          // Create a UUID task token with metadata in the store
          const taskToken = await this.taskStore.create({
            name: (item as any).name || item.elementId,
            labelKey: getLabelKey(item),
            type: 'user',
            instanceId: context.instance.id,
            migrationId: userTaskMigrationId,
            waveId: userTaskWaveId,
            migrationName: instanceData.$name as string | undefined,
            itemId: item.id,
            taskDefinitionName: task.name,
            engineName: task.engineName,
            extensionSlot: task.extensionSlot,
          });

          const callbackUrl = `http://${CALLBACK_HOST}:${BACKEND_PORT}/api/migrations.userTaskCallback`;

          const rawInput =
            ((item as any).input as Record<string, unknown>) || {};
          const input = coerceInputToSchema(rawInput, task.inputSchema);

          // Preserve previous iteration data if re-entering this task
          const { history } = this.preserveHistory(
            instanceData,
            item.elementId,
          );

          // Store $metadata on the user task element data.
          // itemId is included so we can detect re-entry (loop-back) scenarios
          // where the same elementId gets a new item.id.
          instanceData[item.elementId] = {
            input,
            output: undefined, // Clear previous output for re-entered tasks
            $metadata: {
              taskToken,
              itemId: item.id,
              engineName: task.engineName,
              extensionSlot: task.extensionSlot,
            },
            ...(history.length > 0 ? { $history: history } : {}),
          };

          console.log(
            `[UserTask] Invoking user task ${item.elementId} (${implementation}) on engine`,
          );

          try {
            await invokeAsyncTask(
              task,
              input,
              taskToken,
              context.instance.id,
              callbackUrl,
              this.buildCompoundActivityId(context, item.elementId),
              userTaskMigrationId,
              userTaskWaveId,
            );
          } catch (error) {
            const errorMessage =
              error instanceof Error ? error.message : String(error);
            console.error(
              `[UserTask] Failed to invoke user task ${item.elementId}:`,
              errorMessage,
            );

            // Mark the token as failed
            await this.taskStore
              .markFailed(taskToken, errorMessage)
              .catch(() => {});

            // Store the error in instance data so the UI shows it
            instanceData[item.elementId] = {
              ...((instanceData[item.elementId] as object) || {}),
              error: `Failed to invoke engine task: ${errorMessage}`,
            };
            item.endedAt = new Date();

            // Trigger processError to route to boundary error event if available,
            // or terminate the token if no boundary event is attached.
            try {
              await item.token.processError('INVOKE_ERROR', item);
            } catch (processErr) {
              console.error(
                `[UserTask] processError also failed for ${item.elementId}:`,
                processErr instanceof Error ? processErr.message : processErr,
              );
            }
          }
        };

        context.promises.push(invokeUserTask());
      }

      // For CallActivity elements: store metadata when first seen.
      // bpmn-server handles CallActivity natively (bypasses serviceCalled),
      // so we store input/metadata here in the executionEvent hook.
      if (
        item.type === 'bpmn:CallActivity' &&
        (item.status === 'wait' || item.status === 'end')
      ) {
        const existingData = instanceData[item.elementId] as
          | Record<string, unknown>
          | undefined;

        // Only store metadata once (skip if already has $metadata)
        if (!existingData?.$metadata) {
          const ref = getCalledWorkflowRef(item);
          const mappedInput =
            ((item as any).input as Record<string, unknown>) || {};

          const { history } = this.preserveHistory(
            instanceData,
            item.elementId,
          );

          // Resolve childInstanceId from the child execution map
          const childExec = this.childExecutionMap.get(item.id);
          const resolvedChildInstanceId = childExec?.instance?.id || null;

          instanceData[item.elementId] = {
            input: mappedInput,
            output: null,
            $metadata: {
              calledWorkflowId: ref?.workflowId || null,
              calledWorkflowVersion: ref?.version || null,
              calledWorkflowName:
                (item.element as any)?.def?.calledElement || null,
              childInstanceId: resolvedChildInstanceId,
              // Save parent's $input and $name so we can restore them after
              // bpmn-server's engine.invoke merges child data into parent.
              $parentInput: instanceData.$input ?? null,
              $parentName: instanceData.$name ?? null,
            },
            ...(history.length > 0 ? { $history: history } : {}),
          };

          console.log(
            `[CallActivity] ${item.elementId}: stored metadata (status=${item.status})`,
          );
        }
      }

      // For completed CallActivity elements: store child output and apply output mappings.
      // The child's data arrives as item.input (via CallActivity.executionEnded → engine.invoke).
      if (item.type === 'bpmn:CallActivity' && item.status === 'end') {
        this.handleCallActivityCompletion(item, instanceData, context);
      }

      // For completed user tasks: store output and apply output mappings.
      // Primarily handled synchronously via the 'end' (node_end) event so that
      // downstream nodes see the output before evaluating their scripts. This
      // process.* pass remains as a safety net for any case the synchronous
      // hook missed.
      //
      // When a user task loops back, multiple items exist for the same
      // elementId — older items have status='end' but bpmn-server doesn't
      // persist item.input across save/restore, so their input defaults to {}.
      // Only the item matching $metadata.itemId is the current invocation;
      // store output exclusively for that one.
      if (item.type === 'bpmn:UserTask' && item.status === 'end') {
        this.storeUserTaskOutput(item, context);
      }
    }
  }

  /**
   * Store a completed user task's callback output on instance.data[elementId]
   * and apply any camunda:outputParameter target mappings to top-level keys.
   *
   * The callback data arrives as item.input (set by token.signal → node.setInput).
   * Errors are handled via raiseError() before invokeItem, so we only store on
   * success.
   *
   * Idempotent: a second call with output already set is a no-op.
   */
  private storeUserTaskOutput(item: IItem, context: IExecution): void {
    const instanceData = context.instance.data as Record<string, unknown>;
    const elementData = instanceData[item.elementId] as
      | Record<string, unknown>
      | undefined;
    const metadata = elementData?.$metadata as
      | Record<string, unknown>
      | undefined;

    if (!elementData || metadata?.itemId !== item.id || elementData.output)
      return;

    const callbackOutput =
      ((item as any).input as Record<string, unknown>) || {};

    if (callbackOutput.bpmnError) return;

    instanceData[item.elementId] = {
      ...elementData,
      output: callbackOutput,
    };
    this.applyOutputMappings(item, callbackOutput, context);
  }

  // ─── Child Input Wrapping ─────────────────────────────────────────────────────

  /**
   * Wrap child workflow input in $input and coerce types using inputSchema.
   *
   * Called on process.start (after instance.data is set, before nodes execute).
   * No-op for top-level workflows (already wrapped by startWorkflow).
   */
  private handleChildInputWrapping(execution: IExecution): void {
    const parentItemId = (execution.instance as any).parentItemId;
    if (!parentItemId) return; // Not a child workflow

    const instanceData = execution.instance.data as
      | Record<string, unknown>
      | undefined;
    if (!instanceData) return; // Safety check

    // Wrap input in $input to match top-level execution behavior.
    // bpmn-server's CallActivity passes item.input directly without wrapping.
    if (!instanceData.$input) {
      const rawInput = { ...instanceData };
      for (const key of Object.keys(instanceData)) {
        delete instanceData[key];
      }
      instanceData.$input = rawInput;
    }

    // Forward parent's migrationId, waveId, and $name so child tasks are
    // associated with the same migration and appear on the kanban board.
    const parentExec = this.findParentExecutionForItem(parentItemId);
    if (parentExec) {
      const parentData = parentExec.instance.data as Record<string, unknown>;
      const parentInput = parentData.$input as
        | Record<string, unknown>
        | undefined;
      const childInput = instanceData.$input as Record<string, unknown>;
      if (parentInput?.migrationId && !childInput.migrationId) {
        childInput.migrationId = parentInput.migrationId;
      }
      if (parentInput?.waveId && !childInput.waveId) {
        childInput.waveId = parentInput.waveId;
      }
      if (parentData.$name && !instanceData.$name) {
        instanceData.$name = parentData.$name;
      }
    }

    // Coerce input values to correct types using the workflow's inputSchema.
    // bpmn-server produces strings for plain text input parameters.
    try {
      const workflowName = execution.instance.name;
      if (workflowName) {
        const { workflowId, version } = parseWorkflowName(workflowName);
        const inputData = instanceData.$input as
          | Record<string, unknown>
          | undefined;

        if (inputData) {
          const cachedSchema = this.inputSchemaCache.get(
            `${workflowId}:${version}`,
          );
          if (cachedSchema) {
            instanceData.$input = coerceInputToSchema(inputData, cachedSchema);
            console.log(
              `[CallActivity] Coerced child input using cached schema for ${workflowId}:${version}`,
            );
          }

          // Async lookup to populate cache and coerce if not cached
          this.workflowStore
            .getWorkflowVersion(workflowId, version)
            .then((wfVersion) => {
              if (wfVersion?.inputSchema) {
                this.inputSchemaCache.set(
                  `${workflowId}:${version}`,
                  wfVersion.inputSchema,
                );
                if (!cachedSchema) {
                  const currentInput = (
                    execution.instance.data as Record<string, unknown>
                  ).$input as Record<string, unknown> | undefined;
                  if (currentInput) {
                    (
                      execution.instance.data as Record<string, unknown>
                    ).$input = coerceInputToSchema(
                      currentInput,
                      wfVersion.inputSchema,
                    );
                    console.log(
                      `[CallActivity] Coerced child input using fetched schema for ${workflowId}:${version}`,
                    );
                  }
                }
              }
            })
            .catch(() => {});
        }
      }
    } catch (error) {
      console.warn(
        `[CallActivity] Failed to coerce child input:`,
        error instanceof Error ? error.message : error,
      );
    }

    console.log(
      `[CallActivity] Wrapped child input in $input for execution ${execution.instance.id}`,
    );
  }

  // ─── CallActivity Handling ───────────────────────────────────────────────────

  /**
   * Prepare a CallActivity for execution: extract version pin, validate
   * recursion, store metadata, and prepare item.input for the child workflow.
   */
  private async handleCallActivityStart(
    item: IItem,
    context: IExecution,
  ): Promise<void> {
    const elementId = item.elementId;
    const instanceData = context.instance.data as Record<string, unknown>;

    const ref = getCalledWorkflowRef(item);
    if (!ref) {
      throw new Error(
        `CallActivity '${elementId}' has no valid calledElement in workflowId:version format.`,
      );
    }

    console.log(
      `[CallActivity] ${elementId}: starting child workflow ${ref.workflowId}@${ref.version}`,
    );

    const calledElementName =
      (item.element as any)?.def?.calledElement ||
      `${ref.workflowId}:${ref.version}`;
    validateRecursion(instanceData, calledElementName, elementId);

    const mappedInput = ((item as any).input as Record<string, unknown>) || {};
    const { history } = this.preserveHistory(instanceData, elementId);

    instanceData[elementId] = {
      input: mappedInput,
      output: null,
      $metadata: {
        calledWorkflowId: ref.workflowId,
        calledWorkflowVersion: ref.version,
        calledWorkflowName: calledElementName,
        childInstanceId: null,
      },
      ...(history.length > 0 ? { $history: history } : {}),
    };

    // Prepare item.input for the child workflow with $input wrapping and metadata
    const recursionMeta = buildRecursionMetadata(
      instanceData,
      calledElementName,
    );

    // Forward parent's migrationId and $name so child tasks are associated
    // with the same migration and appear on the kanban board.
    const parentInput = instanceData.$input as
      | Record<string, unknown>
      | undefined;
    const childInput = { ...mappedInput };
    if (parentInput?.migrationId && !childInput.migrationId) {
      childInput.migrationId = parentInput.migrationId;
    }
    if (parentInput?.waveId && !childInput.waveId) {
      childInput.waveId = parentInput.waveId;
    }

    (item as any).input = {
      $input: childInput,
      $name: instanceData.$name ?? null,
      $parentInstanceId: context.instance.id,
      $parentItemId: item.id,
      $calledBy: context.instance.name,
      ...recursionMeta,
    };

    // Override calledElement so FilesystemModelsDatastore resolves the correct version
    const def = (item.element as any)?.def;
    if (def) {
      def.calledElement = calledElementName;
    }

    console.log(
      `[CallActivity] ${elementId}: prepared input, calledElement set to '${calledElementName}'`,
    );
  }

  /**
   * Handle CallActivity completion: extract child output from item.input
   * (delivered via engine.invoke) and store under data.{elementId}.output.
   */
  private handleCallActivityCompletion(
    item: IItem,
    instanceData: Record<string, unknown>,
    context: IExecution,
  ): void {
    const elementData = instanceData[item.elementId] as
      | Record<string, unknown>
      | undefined;

    if (!elementData?.$metadata || elementData.output) return;

    const childData = ((item as any).input as Record<string, unknown>) || {};
    const output = extractChildOutput(childData);
    const existingMetadata =
      (elementData.$metadata as Record<string, unknown>) || {};

    instanceData[item.elementId] = {
      ...elementData,
      output,
      $metadata: {
        ...existingMetadata,
        childInstanceId:
          (childData.$childInstanceId as string) ||
          existingMetadata.childInstanceId ||
          null,
      },
    };

    // Apply output mappings (camunda:outputParameter with target attribute)
    this.applyOutputMappings(item, output, context);

    // Clean up child data leaked into parent by engine.invoke's appendData().
    this.cleanupLeakedChildData(
      childData,
      instanceData,
      context,
      item.elementId,
    );

    console.log(
      `[CallActivity] ${item.elementId}: child completed, output stored`,
    );
  }

  /**
   * Remove child data leaked into parent by engine.invoke's appendData(),
   * and restore parent's $input/$name from saved CallActivity metadata.
   */
  private cleanupLeakedChildData(
    childData: Record<string, unknown>,
    instanceData: Record<string, unknown>,
    context: IExecution,
    elementId: string,
  ): void {
    const parentElementIds = new Set<string>();
    const parentItems = context.getItems() as IItem[];
    for (const parentItem of parentItems) {
      if (parentItem.elementId) {
        parentElementIds.add(parentItem.elementId);
      }
    }

    const leakedKeys: string[] = [];
    for (const key of Object.keys(childData)) {
      if (key.startsWith('$')) continue;
      if (parentElementIds.has(key)) continue;
      leakedKeys.push(key);
    }

    for (const key of leakedKeys) {
      delete instanceData[key];
    }

    // Restore $input and $name from saved CallActivity metadata
    const callActivityData = instanceData[elementId] as
      | Record<string, unknown>
      | undefined;
    const metadata = callActivityData?.$metadata as
      | Record<string, unknown>
      | undefined;

    if (metadata) {
      if (metadata.$parentInput !== undefined) {
        instanceData.$input = metadata.$parentInput;
      }
      if (metadata.$parentName !== undefined) {
        instanceData.$name = metadata.$parentName;
      }
    }

    if (leakedKeys.length > 0) {
      console.log(
        `[CallActivity] Cleaned up ${leakedKeys.length} leaked child keys from parent: ${leakedKeys.join(', ')}`,
      );
    }
  }

  // ─── Output Mappings ─────────────────────────────────────────────────────────

  /**
   * Apply output mappings to write task outputs to top-level data keys.
   *
   * Output mappings are configured in BPMN using camunda:outputParameter with a target attribute:
   * <camunda:outputParameter name="result" target="x" />
   *
   * This copies output.result to data.x, enabling loop patterns where a task's output
   * can overwrite a variable that is subsequently used as input to an earlier task.
   */
  private applyOutputMappings(
    item: IItem,
    output: Record<string, unknown>,
    context: IExecution,
  ): void {
    const outputMappings = this.getOutputMappings(item);

    if (!outputMappings || outputMappings.length === 0) return;

    const instanceData = context.instance.data as Record<string, unknown>;

    for (const mapping of outputMappings) {
      // Validate target is not a reserved key (starts with $)
      if (mapping.target.startsWith('$')) {
        console.warn(
          `[OutputMapping] Cannot write to reserved key "${mapping.target}" - skipping`,
        );
        continue;
      }

      // Get the value from output
      const value = output[mapping.name];

      if (value !== undefined) {
        // Write to top-level key (overwrites if exists - this is intentional for loops)
        instanceData[mapping.target] = value;
        console.log(
          `[OutputMapping] data.${mapping.target} = output.${mapping.name}:`,
          value,
        );
      } else {
        console.warn(
          `[OutputMapping] Output field "${mapping.name}" not found in task output - skipping`,
        );
      }
    }
  }

  /**
   * Extract output mappings from BPMN element definition.
   *
   * Looks for camunda:outputParameter elements with a target attribute within
   * camunda:InputOutput extension elements.
   */
  private getOutputMappings(item: IItem): OutputMapping[] | null {
    // Access the element definition from the item
    // bpmn-server stores the BPMN element definition in item.element.def
    const element = item.element as any;
    const extensionElements = element?.def?.extensionElements?.values;

    if (!extensionElements) return null;

    // Find camunda:InputOutput element (case-insensitive check)
    const inputOutput = extensionElements.find(
      (ext: any) =>
        ext.$type === 'camunda:InputOutput' ||
        ext.$type === 'camunda:inputOutput',
    );

    if (!inputOutput) return null;

    // bpmn-server stores children in $children array, not outputParameters
    const children =
      inputOutput.$children || inputOutput.outputParameters || [];

    // Filter to only output parameters with target attribute
    const mappings: OutputMapping[] = [];

    for (const param of children) {
      // Check if this is an output parameter (case-insensitive)
      const isOutputParam =
        param.$type === 'camunda:OutputParameter' ||
        param.$type === 'camunda:outputParameter';

      if (!isOutputParam) continue;

      // Check for target attribute
      const target = param.target || param.$attrs?.target;

      // Only include parameters that have a target attribute
      // These are output mappings to top-level data keys
      if (target) {
        mappings.push({
          name: param.name,
          target: target,
        });
      }
    }

    if (mappings.length > 0) {
      console.log(
        `[OutputMapping] Found ${mappings.length} output mappings:`,
        mappings,
      );
    }

    return mappings.length > 0 ? mappings : null;
  }
}

/**
 * Every workflow MAT runs is started for a migration, and tasks are stored
 * under their migration, so an instance without one cannot hand out tasks.
 */
function requireMigrationId(
  $input: Record<string, unknown> | undefined,
  instanceId: string,
): string {
  const migrationId = $input?.migrationId;
  if (typeof migrationId !== 'string' || migrationId === '') {
    throw new Error(
      `Instance ${instanceId} has no $input.migrationId; a task cannot exist without a migration`,
    );
  }
  return migrationId;
}
