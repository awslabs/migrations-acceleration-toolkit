/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { VM } from 'vm2';
import type { IScriptHandler, IItem, IToken, IExecution } from 'bpmn-server';

/**
 * Script handler for bpmn-server that provides sandboxed JavaScript execution.
 *
 * The script handler is used for:
 * - Input/output mappings (camunda:inputOutput)
 * - Conditional expressions on sequence flows
 * - Script tasks
 * - Execution listeners
 *
 * Only `data` (the instance data) is available in the sandbox.
 * This is a simplified, secure approach compared to bpmn-server's default
 * which exposes many internal objects.
 */
export class ScriptHandler implements IScriptHandler {
  private timeout: number;

  /**
   * Create a new ScriptHandler.
   *
   * @param timeout - Maximum execution time for scripts in milliseconds (default: 1000ms)
   */
  constructor(timeout = 1000) {
    this.timeout = timeout;
  }

  /**
   * Evaluate a JavaScript expression in a sandboxed VM.
   * Only `data` (the instance data) is available in the sandbox.
   *
   * For condition expressions on flows, if an error occurs:
   * - The error is stored in instance data under the flow element ID
   * - The flow is discarded (returns false)
   * - The workflow continues with the default flow
   * - The error can be displayed in the UI on the flow element
   *
   * @param scope - The bpmn-server scope (Item or Token)
   * @param expression - The JavaScript expression to evaluate
   * @returns The result of evaluating the expression, or false on error
   */
  evaluateExpression(scope: IItem | IToken, expression: string): unknown {
    if (!expression) return undefined;

    // Remove leading $ if present (Camunda expression syntax)
    let script = expression;
    if (expression.startsWith('$')) {
      script = expression.substring(1);
    }

    // Extract element ID from scope for error reporting
    const elementId = this.extractElementIdFromScope(scope);

    try {
      const data = this.extractDataFromScope(scope);

      console.log('[ScriptHandler] Evaluating:', script);
      console.log('[ScriptHandler] Data keys:', Object.keys(data));

      const result = this.evaluateInSandbox(script, data);

      console.log('[ScriptHandler] Result:', result);
      return result;
    } catch (error) {
      const errorMessage =
        error instanceof Error ? error.message : String(error);
      console.error(
        '[ScriptHandler] Error evaluating expression:',
        script,
        errorMessage,
      );

      // Store the error in the execution data so it can be displayed in the UI
      // The flow will be discarded but the error will be visible on the flow element
      this.storeConditionError(scope, elementId, errorMessage, script);

      // Return false to discard this flow - the default flow will be taken
      // The error is stored in instance data and can be displayed in the UI
      return false;
    }
  }

  /**
   * Store condition error information in the execution data.
   * This allows the error to be retrieved and displayed in the UI.
   */
  private storeConditionError(
    scope: IItem | IToken,
    elementId: string | undefined,
    errorMessage: string,
    expression: string,
  ): void {
    try {
      // Get the execution context to store the error
      let execution: IExecution | undefined;

      if ('context' in scope && scope.context) {
        execution = scope.context as IExecution;
      } else if ('execution' in scope && scope.execution) {
        execution = scope.execution as IExecution;
      }

      if (execution && execution.instance && elementId) {
        // Store error in instance data under the element ID
        const instanceData = execution.instance.data as Record<string, unknown>;
        instanceData[elementId] = {
          ...((instanceData[elementId] as Record<string, unknown>) || {}),
          error: `Condition expression error: ${errorMessage}`,
          conditionExpression: expression,
        };

        console.log(
          `[ScriptHandler] Stored condition error for flow element ${elementId}`,
        );
      }
    } catch (storeError) {
      console.error(
        '[ScriptHandler] Failed to store condition error:',
        storeError,
      );
    }
  }

  /**
   * Extract the element ID from a bpmn-server scope object for error reporting.
   *
   * @param scope - The scope object from bpmn-server (Item, Token, or Execution)
   * @returns The element ID if available, undefined otherwise
   */
  private extractElementIdFromScope(
    scope: IItem | IToken | IExecution,
  ): string | undefined {
    // Item has elementId directly
    if ('elementId' in scope && typeof scope.elementId === 'string') {
      return scope.elementId;
    }

    // Token has currentNode with id
    if (
      'currentNode' in scope &&
      scope.currentNode &&
      typeof scope.currentNode === 'object' &&
      'id' in scope.currentNode
    ) {
      return scope.currentNode.id as string;
    }

    return undefined;
  }

  /**
   * Execute a JavaScript script in a sandboxed VM.
   * Only `data` (the instance data) is available in the sandbox.
   *
   * @param scope - The bpmn-server scope (Item or Execution)
   * @param script - The JavaScript script to execute
   * @returns The result of executing the script
   */
  executeScript(scope: IItem | IExecution, script: string): unknown {
    if (!script) return undefined;

    try {
      const data = this.extractDataFromScope(scope);

      console.log('[ScriptHandler] Executing script');
      console.log('[ScriptHandler] Data keys:', Object.keys(data));

      const result = this.evaluateInSandbox(script, data);

      console.log('[ScriptHandler] Result:', result);
      return result;
    } catch (error) {
      console.error('[ScriptHandler] Error executing script:', error);
      throw error;
    }
  }

  /**
   * Evaluate a JavaScript expression in a sandboxed VM.
   * Only `data` is available in the sandbox - no access to Node.js APIs.
   *
   * @param expression - The JavaScript expression to evaluate (e.g., "data.Task1.output.result")
   * @param data - The data object to make available in the sandbox
   * @returns The result of evaluating the expression
   */
  private evaluateInSandbox(
    expression: string,
    data: Record<string, unknown>,
  ): unknown {
    const vm = new VM({
      timeout: this.timeout,
      sandbox: { data },
      eval: false, // Disable eval() in sandbox
      wasm: false, // Disable WebAssembly in sandbox
    });

    return vm.run(expression);
  }

  /**
   * Extract instance data from a bpmn-server scope object.
   *
   * bpmn-server passes one of three scope types to scriptHandler:
   * - Item: has `.data` getter → token.data → execution.getData()
   * - Token: has `.data` getter → execution.getData()
   * - Execution: NO `.data` getter, has `.instance.data`
   *
   * Item and Token provide access to instance data through `.data` getter.
   * Execution requires accessing `.instance.data` directly.
   *
   * @param scope - The scope object from bpmn-server (Item, Token, or Execution)
   * @returns The instance data object
   */
  private extractDataFromScope(
    scope: IItem | IToken | IExecution,
  ): Record<string, unknown> {
    // Item and Token have .data getters that return instance data
    if ('data' in scope && scope.data && typeof scope.data === 'object') {
      return scope.data as Record<string, unknown>;
    }

    // Execution has no .data getter - access via .instance.data
    if ('instance' in scope && scope.instance?.data) {
      return scope.instance.data as Record<string, unknown>;
    }

    return {};
  }
}
