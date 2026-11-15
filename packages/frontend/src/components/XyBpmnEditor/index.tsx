/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
/**
 * XyBpmnEditor - xyflow-based BPMN editor.
 *
 * Uses bpmn-js Modeler as a headless engine for data manipulation, XML export,
 * undo/redo, and Camunda moddle integration. Renders the diagram with xyflow
 * using the same visual style as the XyBpmnViewer.
 */

import { useEffect, useRef, useState, useCallback, useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import Modeler from 'bpmn-js/lib/Modeler';
import camundaModdleDescriptor from 'camunda-bpmn-moddle/resources/camunda.json';
import {
  ReactFlow,
  ReactFlowProvider,
  Background,
  BackgroundVariant,
  Controls,
  useReactFlow,
  useNodesState,
  useEdgesState,
  type Connection,
  type Edge,
} from '@xyflow/react';
import '@xyflow/react/dist/style.css';

import CustomPaletteProvider from '../BpmnModeler/CustomPaletteProvider';
import CustomReplaceMenuProvider from '../BpmnModeler/CustomReplaceMenuProvider';
import { parseBpmnXml } from '../XyBpmnViewer/bpmn-to-xyflow.js';
import { editorNodeTypes } from './editor-nodes/index.js';
import { editorEdgeTypes } from './editor-edges/index.js';
import type { BpmnNode, BpmnParseResult } from '../XyBpmnViewer/types.js';
import { Z_INDEX } from '../XyBpmnViewer/nodes/shared.js';
import { EditorContext, type EditorContextValue } from './EditorContext.js';
import { Palette } from './Palette.js';
import '../XyBpmnViewer/styles.css';
import './styles.css';

// Stable references for ReactFlow props — inline objects would create new
// references every render, retriggering internal xyflow effects.
const DELETE_KEY_CODE = ['Backspace', 'Delete'];
const PRO_OPTIONS = { hideAttribution: true };

interface XyBpmnEditorProps {
  xml?: string;
  onXmlChange?: (xml: string) => void;
  onError?: (error: Error) => void;
  onModelerReady?: (modeler: Modeler) => void;
}

/**
 * Convert parsed BPMN nodes/edges into editor-friendly xyflow data.
 * Initialises routingPoints from BPMN DI waypoints (intermediate points
 * between source and target).
 */
function toEditorNodes(result: BpmnParseResult): {
  nodes: BpmnNode[];
  edges: Edge[];
} {
  const nodes = result.nodes.map((n) => ({
    ...n,
    draggable: true,
  }));

  const edges: Edge[] = result.edges.map((e) => {
    // BPMN DI waypoints include source and target endpoints.
    // routingPoints are the intermediate bend points (everything except first/last).
    const wp = e.data?.waypoints ?? [];
    const routingPoints = wp.length > 2 ? wp.slice(1, -1) : [];

    return {
      id: e.id,
      source: e.source,
      target: e.target,
      type: 'editorEdge',
      zIndex: Z_INDEX.edge,
      label: e.data?.label || undefined,
      data: { ...e.data, routingPoints },
    };
  });

  return { nodes, edges };
}

// Typed accessors for bpmn-js services to reduce `as any` casts.
// bpmn-js doesn't expose complete TS types for its internal services.
interface BpmnModeling {
  moveElements(elements: BpmnElement[], delta: { x: number; y: number }): void;
  connect(source: BpmnElement, target: BpmnElement): void;
  removeElements(elements: BpmnElement[]): void;
  createShape(
    shape: BpmnElement,
    position: { x: number; y: number },
    target: BpmnElement,
    hints?: Record<string, unknown>,
  ): void;
  updateWaypoints(
    connection: BpmnElement,
    waypoints: Array<{ x: number; y: number }>,
  ): void;
  moveShape(shape: BpmnElement, delta: { x: number; y: number }): void;
  updateAttachment(shape: BpmnElement, newHost: BpmnElement | null): void;
}

interface BpmnElement {
  id: string;
  x: number;
  y: number;
  width: number;
  height: number;
  businessObject: { $type: string; [key: string]: unknown };
  host?: BpmnElement;
  label?: BpmnElement;
  [key: string]: unknown;
}

interface BpmnElementRegistry {
  get(id: string): BpmnElement | undefined;
  forEach(callback: (element: BpmnElement) => void): void;
}

interface BpmnElementFactory {
  createShape(attrs: Record<string, unknown>): BpmnElement;
}

interface BpmnCanvas {
  getRootElement(): BpmnElement;
}

interface BpmnCommandStack {
  canUndo(): boolean;
  canRedo(): boolean;
  undo(): void;
  redo(): void;
}

interface BpmnSelection {
  select(element: BpmnElement | null): void;
}

interface BpmnEventBus {
  on(event: string, callback: () => void): void;
}

function getModeling(modeler: Modeler): BpmnModeling {
  return modeler.get('modeling') as unknown as BpmnModeling;
}

function getElementRegistry(modeler: Modeler): BpmnElementRegistry {
  return modeler.get('elementRegistry') as unknown as BpmnElementRegistry;
}

function getElementFactory(modeler: Modeler): BpmnElementFactory {
  return modeler.get('elementFactory') as unknown as BpmnElementFactory;
}

function getCanvas(modeler: Modeler): BpmnCanvas {
  return modeler.get('canvas') as unknown as BpmnCanvas;
}

function getCommandStack(modeler: Modeler): BpmnCommandStack {
  return modeler.get('commandStack') as unknown as BpmnCommandStack;
}

function getSelection(modeler: Modeler): BpmnSelection {
  return modeler.get('selection') as unknown as BpmnSelection;
}

function XyBpmnEditorInner({
  xml,
  onXmlChange,
  onError,
  onModelerReady,
}: XyBpmnEditorProps) {
  const { t } = useTranslation('bpmn-viewer');
  const { fitView, screenToFlowPosition, getNodes } = useReactFlow();
  const [nodes, setNodes, onNodesChange] = useNodesState<BpmnNode>([]);
  const [edges, setEdges, onEdgesChange] = useEdgesState<Edge>([]);
  const [isReady, setIsReady] = useState(false);
  const modelerRef = useRef<Modeler | null>(null);
  const modelerContainerRef = useRef<HTMLDivElement>(null);
  const lastXmlRef = useRef<string>('');
  const isSyncingRef = useRef(false);
  const onXmlChangeRef = useRef(onXmlChange);
  const onModelerReadyRef = useRef(onModelerReady);
  onXmlChangeRef.current = onXmlChange;
  onModelerReadyRef.current = onModelerReady;

  // Track whether initial import has completed to avoid spurious onXmlChange calls
  const initialImportDoneRef = useRef(false);

  // After undo/redo, edge waypoints in bpmn-js revert but the merge logic
  // would keep old React references with stale routingPoints. This flag
  // tells syncFromModeler to do a full edge replacement.
  const forceEdgeRefreshRef = useRef(false);

  // When syncFromModeler notifies the parent via onXmlChange, the parent may
  // format/transform the XML and pass it back as the xml prop. This creates a
  // string mismatch (formatted !== raw) that would trigger a full re-import,
  // destroying all local state (routingPoints, viewport position, etc.).
  // This flag tells the import effect to skip one round-trip.
  const skipNextImportRef = useRef(false);

  /** Re-parse XML from bpmn-js and update xyflow */
  const syncFromModeler = useCallback(async () => {
    if (!modelerRef.current || isSyncingRef.current) return;
    try {
      const { xml: newXml } = await modelerRef.current.saveXML();
      if (newXml && newXml !== lastXmlRef.current) {
        lastXmlRef.current = newXml;
        // Only notify parent of changes after the initial import is done
        if (initialImportDoneRef.current && onXmlChangeRef.current) {
          // The parent may format/transform the XML before passing it back
          // as the xml prop. Flag the import effect to skip one round-trip
          // so we don't do a destructive full re-import.
          skipNextImportRef.current = true;
          onXmlChangeRef.current(newXml);
        }
        const result = await parseBpmnXml(newXml);
        const { nodes: editorNodes, edges: editorEdges } =
          toEditorNodes(result);

        // Merge nodes: keep existing React references when nothing meaningful
        // changed so memo'd node components skip re-rendering. If the entire
        // array is unchanged, return the prev reference so React skips the
        // state update entirely (no re-render, no xyflow fitView retrigger).
        setNodes((prevNodes) => {
          const prevMap = new Map(prevNodes.map((n) => [n.id, n]));
          let anyChanged = prevNodes.length !== editorNodes.length;
          const merged = editorNodes.map((newNode) => {
            const prev = prevMap.get(newNode.id);
            if (
              prev &&
              prev.position.x === newNode.position.x &&
              prev.position.y === newNode.position.y &&
              prev.type === newNode.type &&
              prev.data.label === newNode.data.label &&
              prev.data.bpmnType === newNode.data.bpmnType
            ) {
              return prev;
            }
            anyChanged = true;
            return newNode;
          });
          return anyChanged ? merged : prevNodes;
        });

        // Merge edges: preserve routingPoints and keep existing references
        // for unchanged edges. Return prev array when nothing changed.
        // After undo/redo, force full replacement so waypoints from bpmn-js
        // are picked up fresh.
        const forceRefresh = forceEdgeRefreshRef.current;
        forceEdgeRefreshRef.current = false;

        if (forceRefresh) {
          setEdges(editorEdges);
        } else {
          setEdges((prevEdges) => {
            const prevMap = new Map(prevEdges.map((e) => [e.id, e]));
            let anyChanged = prevEdges.length !== editorEdges.length;
            const merged = editorEdges.map((newEdge) => {
              const prev = prevMap.get(newEdge.id);
              if (!prev) {
                anyChanged = true;
                return {
                  ...newEdge,
                  data: { ...newEdge.data, routingPoints: [] },
                };
              }
              if (
                prev.source === newEdge.source &&
                prev.target === newEdge.target &&
                prev.label === newEdge.label
              ) {
                return prev;
              }
              anyChanged = true;
              const rp = (prev.data as any)?.routingPoints ?? [];
              return {
                ...newEdge,
                data: { ...newEdge.data, routingPoints: rp },
              };
            });
            return anyChanged ? merged : prevEdges;
          });
        }
      }
    } catch (err) {
      console.error('Error syncing from modeler:', err);
    }
  }, [setNodes, setEdges]);

  // Initialize bpmn-js modeler
  useEffect(() => {
    if (!modelerContainerRef.current || modelerRef.current) return;

    const modeler = new Modeler({
      container: modelerContainerRef.current,
      keyboard: { bindTo: document.body },
      moddleExtensions: { camunda: camundaModdleDescriptor },
      additionalModules: [
        {
          __init__: ['customPaletteProvider', 'customReplaceMenuProvider'],
          customPaletteProvider: ['type', CustomPaletteProvider],
          customReplaceMenuProvider: ['type', CustomReplaceMenuProvider],
        },
      ],
    });

    modelerRef.current = modeler;

    const eventBus = modeler.get('eventBus') as unknown as BpmnEventBus;
    eventBus.on('commandStack.changed', () => syncFromModeler());
    eventBus.on('import.done', () => syncFromModeler());

    // Notify parent after modeler is created
    onModelerReadyRef.current?.(modeler);

    return () => {
      modeler.destroy();
      modelerRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Undo/redo keyboard shortcuts → bpmn-js command stack
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (!modelerRef.current) return;
      const isMod = e.metaKey || e.ctrlKey;
      if (!isMod) return;

      if (e.key === 'z' && !e.shiftKey) {
        e.preventDefault();
        const commandStack = getCommandStack(modelerRef.current);
        if (commandStack.canUndo()) {
          forceEdgeRefreshRef.current = true;
          commandStack.undo();
        }
      } else if (e.key === 'y' || (e.key === 'z' && e.shiftKey)) {
        e.preventDefault();
        const commandStack = getCommandStack(modelerRef.current);
        if (commandStack.canRedo()) {
          forceEdgeRefreshRef.current = true;
          commandStack.redo();
        }
      }
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, []);

  // Import XML when it changes.
  // IMPORTANT: Don't create an empty diagram immediately - the xml prop may
  // arrive asynchronously from the backend. Only create empty if xml is
  // explicitly passed as empty string. undefined/null means "still loading".
  useEffect(() => {
    const modeler = modelerRef.current;
    if (!modeler) return;

    // xml=undefined means data is still loading from backend - do nothing
    if (xml === undefined || xml === null) return;

    // Skip round-trip re-imports: syncFromModeler already updated local state,
    // the parent just formatted the XML and passed it back. Sync lastXmlRef
    // so future comparisons use the (potentially formatted) version.
    if (skipNextImportRef.current) {
      skipNextImportRef.current = false;
      lastXmlRef.current = xml;
      return;
    }

    // xml="" means explicitly create empty diagram (e.g. create-workflow page)
    if (xml === '') {
      if (!isReady) {
        modeler
          .createDiagram()
          .then(async () => {
            const { xml: newXml } = await modeler.saveXML();
            if (newXml) {
              lastXmlRef.current = newXml;
              const result = await parseBpmnXml(newXml);
              const { nodes: editorNodes, edges: editorEdges } =
                toEditorNodes(result);
              setNodes(editorNodes);
              setEdges(editorEdges);
              setIsReady(true);
              initialImportDoneRef.current = true;
              setTimeout(() => fitView({ padding: 0.1 }), 100);
            }
          })
          .catch((err) => onError?.(err));
      }
      return;
    }

    // Skip if XML hasn't changed
    if (xml === lastXmlRef.current) return;
    lastXmlRef.current = xml;

    modeler
      .importXML(xml)
      .then(async () => {
        const result = await parseBpmnXml(xml);
        const { nodes: editorNodes, edges: editorEdges } =
          toEditorNodes(result);
        setNodes(editorNodes);
        setEdges(editorEdges);
        setIsReady(true);
        // Mark initial import as done so subsequent changes notify parent
        initialImportDoneRef.current = true;
        setTimeout(() => fitView({ padding: 0.1 }), 100);
      })
      .catch((err) => {
        console.error('Error importing BPMN:', err);
        onError?.(err);
      });
  }, [xml, onError, setNodes, setEdges, fitView, isReady]);

  // Node drag end → update position in bpmn-js.
  // For boundary events: if dragged onto a task, attach to it.
  const onNodeDragStop = useCallback(
    (_: any, node: BpmnNode) => {
      if (!modelerRef.current) return;
      const modeling = getModeling(modelerRef.current);
      const elementRegistry = getElementRegistry(modelerRef.current);
      const element = elementRegistry.get(node.id);
      if (!element) return;

      // Boundary events can't be freely dragged — they're managed by
      // bpmn-js and created via palette drop onto a host task.
      // Revert xyflow's drag by snapping back to the bpmn-js position.
      if (node.data.bpmnType === 'bpmn:BoundaryEvent') {
        setNodes((prev) =>
          prev.map((n) =>
            n.id === node.id
              ? { ...n, position: { x: element.x, y: element.y } }
              : n,
          ),
        );
        return;
      }

      isSyncingRef.current = true;
      try {
        const dx = node.position.x - element.x;
        const dy = node.position.y - element.y;
        if (dx !== 0 || dy !== 0) {
          modeling.moveElements([element], { x: dx, y: dy });
        }
      } finally {
        isSyncingRef.current = false;
      }
    },
    [setNodes],
  );

  // Connect → create sequence flow in bpmn-js
  const onConnect = useCallback((connection: Connection) => {
    if (!modelerRef.current || !connection.source || !connection.target) return;
    const modeling = getModeling(modelerRef.current);
    const elementRegistry = getElementRegistry(modelerRef.current);
    const sourceEl = elementRegistry.get(connection.source);
    const targetEl = elementRegistry.get(connection.target);
    if (sourceEl && targetEl) {
      modeling.connect(sourceEl, targetEl);
      // syncFromModeler will be triggered by commandStack.changed
    }
  }, []);

  // Selection → sync to bpmn-js
  const onNodeClick = useCallback((_: React.MouseEvent, node: BpmnNode) => {
    if (!modelerRef.current) return;
    const selection = getSelection(modelerRef.current);
    const elementRegistry = getElementRegistry(modelerRef.current);
    const element = elementRegistry.get(node.id);
    if (element) selection.select(element);
  }, []);

  const onEdgeClick = useCallback((_: React.MouseEvent, edge: Edge) => {
    if (!modelerRef.current) return;
    const selection = getSelection(modelerRef.current);
    const elementRegistry = getElementRegistry(modelerRef.current);
    const element = elementRegistry.get(edge.id);
    if (element) selection.select(element);
  }, []);

  const onPaneClick = useCallback(() => {
    if (!modelerRef.current) return;
    const selection = getSelection(modelerRef.current);
    selection.select(null);
  }, []);

  // Delete → remove from bpmn-js
  const onNodesDelete = useCallback((deletedNodes: BpmnNode[]) => {
    if (!modelerRef.current) return;
    const modeling = getModeling(modelerRef.current);
    const elementRegistry = getElementRegistry(modelerRef.current);
    const elements = deletedNodes
      .map((n) => elementRegistry.get(n.id))
      .filter((el): el is BpmnElement => !!el);
    if (elements.length) modeling.removeElements(elements);
  }, []);

  const onEdgesDelete = useCallback((deletedEdges: Edge[]) => {
    if (!modelerRef.current) return;
    const modeling = getModeling(modelerRef.current);
    const elementRegistry = getElementRegistry(modelerRef.current);
    const elements = deletedEdges
      .map((e) => elementRegistry.get(e.id))
      .filter((el): el is BpmnElement => !!el);
    if (elements.length) modeling.removeElements(elements);
  }, []);

  // Palette drop → create element in bpmn-js
  const onDragOver = useCallback((event: React.DragEvent) => {
    event.preventDefault();
    event.dataTransfer.dropEffect = 'move';
  }, []);

  const onDrop = useCallback(
    (event: React.DragEvent) => {
      event.preventDefault();
      const rawType = event.dataTransfer.getData('application/bpmn-type');
      if (!rawType || !modelerRef.current) return;

      const position = screenToFlowPosition({
        x: event.clientX,
        y: event.clientY,
      });

      const modeling = getModeling(modelerRef.current);
      const elementFactory = getElementFactory(modelerRef.current);
      const canvas = getCanvas(modelerRef.current);
      const elementRegistry = getElementRegistry(modelerRef.current);
      const rootElement = canvas.getRootElement();

      // Boundary events use "boundary:<definition>" format
      if (rawType.startsWith('boundary:')) {
        const defType = rawType.substring('boundary:'.length); // "error"

        // Find the host task under the drop position. Use getNodes() for
        // live state with measured dimensions from xyflow.
        const ATTACHABLE_TYPES = new Set(['bpmnTask', 'callActivity']);
        const currentNodes = getNodes();
        const hostNode = currentNodes.find((n) => {
          if (!ATTACHABLE_TYPES.has(n.type ?? '')) return false;
          const w = (n as any).measured?.width ?? (n as any).width ?? 100;
          const h = (n as any).measured?.height ?? (n as any).height ?? 80;
          return (
            position.x >= n.position.x &&
            position.x <= n.position.x + w &&
            position.y >= n.position.y &&
            position.y <= n.position.y + h
          );
        });

        if (!hostNode) return;

        const hostElement = elementRegistry.get(hostNode.id);
        if (!hostElement) return;

        const eventDefMap: Record<string, string> = {
          error: 'bpmn:ErrorEventDefinition',
        };

        const shape = elementFactory.createShape({
          type: 'bpmn:BoundaryEvent',
          eventDefinitionType: eventDefMap[defType],
          cancelActivity: true,
        });

        const attachPos = {
          x: hostElement.x + hostElement.width / 2,
          y: hostElement.y + hostElement.height,
        };

        modeling.createShape(shape, attachPos, hostElement, { attach: true });
        return;
      }

      const shape = elementFactory.createShape({ type: rawType });
      modeling.createShape(shape, position, rootElement);
    },
    [screenToFlowPosition, getNodes],
  );

  // Persist edge routing to bpmn-js DI via modeling.updateWaypoints.
  // Suppresses the commandStack.changed → syncFromModeler round-trip
  // (we already have the correct state locally) but still notifies the
  // parent so the updated XML gets saved.
  const syncEdgeWaypoints = useCallback(
    (edgeId: string, waypoints: Array<{ x: number; y: number }>) => {
      if (!modelerRef.current) return;
      const modeling = getModeling(modelerRef.current);
      const elementRegistry = getElementRegistry(modelerRef.current);
      const connection = elementRegistry.get(edgeId);
      if (!connection) return;
      isSyncingRef.current = true;
      try {
        modeling.updateWaypoints(connection, waypoints);
      } finally {
        isSyncingRef.current = false;
      }
      // Notify parent with updated XML so waypoints are persisted on save
      modelerRef.current.saveXML().then(({ xml: newXml }) => {
        if (newXml) {
          lastXmlRef.current = newXml;
          if (initialImportDoneRef.current && onXmlChangeRef.current) {
            skipNextImportRef.current = true;
            onXmlChangeRef.current(newXml);
          }
        }
      });
    },
    [],
  );

  // Move a connection's label shape in bpmn-js by a delta.
  const syncLabelPosition = useCallback(
    (edgeId: string, delta: { x: number; y: number }) => {
      if (!modelerRef.current) return;
      const modeling = getModeling(modelerRef.current);
      const elementRegistry = getElementRegistry(modelerRef.current);
      const connection = elementRegistry.get(edgeId);
      if (!connection?.label) return;
      isSyncingRef.current = true;
      try {
        modeling.moveShape(connection.label, delta);
      } finally {
        isSyncingRef.current = false;
      }
      modelerRef.current.saveXML().then(({ xml: newXml }) => {
        if (newXml) {
          lastXmlRef.current = newXml;
          if (initialImportDoneRef.current && onXmlChangeRef.current) {
            skipNextImportRef.current = true;
            onXmlChangeRef.current(newXml);
          }
        }
      });
    },
    [],
  );

  const editorContextValue: EditorContextValue = useMemo(
    () => ({ syncEdgeWaypoints, syncLabelPosition }),
    [syncEdgeWaypoints, syncLabelPosition],
  );

  return (
    <EditorContext.Provider value={editorContextValue}>
      <div className="xy-bpmn-editor-container">
        <div ref={modelerContainerRef} className="xy-bpmn-editor-modeler" />

        <Palette />

        <div className="xy-bpmn-editor-canvas">
          <ReactFlow
            nodes={nodes}
            edges={edges}
            onNodesChange={onNodesChange}
            onEdgesChange={onEdgesChange}
            onConnect={onConnect}
            onNodeDragStop={onNodeDragStop}
            onNodeClick={onNodeClick}
            onEdgeClick={onEdgeClick}
            onPaneClick={onPaneClick}
            onNodesDelete={onNodesDelete}
            onEdgesDelete={onEdgesDelete}
            onDragOver={onDragOver}
            onDrop={onDrop}
            nodeTypes={editorNodeTypes}
            edgeTypes={editorEdgeTypes}
            nodesDraggable={true}
            nodesConnectable={true}
            elementsSelectable={true}
            edgesFocusable={true}
            deleteKeyCode={DELETE_KEY_CODE}
            minZoom={0.1}
            maxZoom={2}
            proOptions={PRO_OPTIONS}
          >
            <Background
              variant={BackgroundVariant.Dots}
              gap={16}
              size={1}
              color="#ddd"
            />
            <Controls />
          </ReactFlow>
          {!isReady && (
            <div className="xy-bpmn-viewer-loading">{t('loading.editor')}</div>
          )}
        </div>
      </div>
    </EditorContext.Provider>
  );
}

export function XyBpmnEditor(props: XyBpmnEditorProps) {
  return (
    <ReactFlowProvider>
      <XyBpmnEditorInner {...props} />
    </ReactFlowProvider>
  );
}

export default XyBpmnEditor;
