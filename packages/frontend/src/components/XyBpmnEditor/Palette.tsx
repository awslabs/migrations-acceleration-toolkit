/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { useCallback, useRef, useEffect, type ReactNode } from 'react';
import { Icon } from '@cloudscape-design/components';
import type { IconProps } from '@cloudscape-design/components';

interface PaletteItem {
  type: string;
  label: string;
  icon?: IconProps.Name;
  svgIcon?: ReactNode;
  group: string;
}

const PALETTE_ITEMS: PaletteItem[] = [
  {
    type: 'bpmn:StartEvent',
    label: 'Start Event',
    svgIcon: (
      <svg width="16" height="16" viewBox="0 0 16 16">
        <circle
          cx="8"
          cy="8"
          r="7"
          fill="#fff"
          stroke="#555"
          strokeWidth="1.5"
        />
      </svg>
    ),
    group: 'Events',
  },
  {
    type: 'bpmn:EndEvent',
    label: 'End Event',
    svgIcon: (
      <svg width="16" height="16" viewBox="0 0 16 16">
        <circle
          cx="8"
          cy="8"
          r="6.5"
          fill="#fff"
          stroke="#555"
          strokeWidth="3"
        />
      </svg>
    ),
    group: 'Events',
  },
  {
    type: 'boundary:error',
    label: 'Error Boundary',
    icon: 'status-warning',
    group: 'Events',
  },
  {
    type: 'bpmn:UserTask',
    label: 'User Task',
    icon: 'user-profile',
    group: 'Tasks',
  },
  {
    type: 'bpmn:ServiceTask',
    label: 'Service Task',
    icon: 'settings',
    group: 'Tasks',
  },
  {
    type: 'bpmn:SendTask',
    label: 'Send Task',
    icon: 'upload',
    group: 'Tasks',
  },
  {
    type: 'bpmn:ReceiveTask',
    label: 'Receive Task',
    icon: 'download',
    group: 'Tasks',
  },
  {
    type: 'bpmn:CallActivity',
    label: 'Nested Workflow',
    icon: 'share',
    group: 'Tasks',
  },
  {
    type: 'bpmn:ExclusiveGateway',
    label: 'Exclusive Gateway',
    svgIcon: (
      <svg width="20" height="20" viewBox="0 0 20 20">
        <polygon
          points="10,1 19,10 10,19 1,10"
          fill="#fff"
          stroke="#555"
          strokeWidth="1.5"
        />
        <line
          x1="6.5"
          y1="6.5"
          x2="13.5"
          y2="13.5"
          stroke="#666"
          strokeWidth="2"
        />
        <line
          x1="13.5"
          y1="6.5"
          x2="6.5"
          y2="13.5"
          stroke="#666"
          strokeWidth="2"
        />
      </svg>
    ),
    group: 'Gateways',
  },
  {
    type: 'bpmn:ParallelGateway',
    label: 'Parallel Gateway',
    svgIcon: (
      <svg width="20" height="20" viewBox="0 0 20 20">
        <polygon
          points="10,1 19,10 10,19 1,10"
          fill="#fff"
          stroke="#555"
          strokeWidth="1.5"
        />
        <line
          x1="10"
          y1="5.5"
          x2="10"
          y2="14.5"
          stroke="#666"
          strokeWidth="2"
        />
        <line
          x1="5.5"
          y1="10"
          x2="14.5"
          y2="10"
          stroke="#666"
          strokeWidth="2"
        />
      </svg>
    ),
    group: 'Gateways',
  },
];

/* ── Drag preview SVGs (full-size node shapes) ── */

const STATUS_DOT = `
  <circle cx="11" cy="11" r="6" fill="none" stroke="#999" stroke-width="1.5"/>
  <circle cx="11" cy="11" r="3" fill="#999"/>`;

const CAUTION_ICON = `
  <path d="M18 10l-7 12h14L18 10z" fill="none" stroke="#666"
    stroke-width="1.5" stroke-linejoin="round"/>
  <line x1="18" y1="15" x2="18" y2="19" stroke="#666"
    stroke-width="1.5" stroke-linecap="round"/>
  <circle cx="18" cy="21" r="0.8" fill="#666"/>`;

const TASK_ICONS: Record<string, string> = {
  'bpmn:UserTask': `<g transform="translate(83,4) scale(0.75)" fill="none" stroke="#666" stroke-width="1.5" stroke-linejoin="round">
    <path d="M8 7c1.66 0 3-1.34 3-3S9.66 1 8 1 5 2.34 5 4s1.34 3 3 3Z"/>
    <path d="M2 16v-3c0-1.66 1.34-3 3-3h6c1.66 0 3 1.34 3 3v3"/>
  </g>`,
  'bpmn:ServiceTask': `<g transform="translate(83,4) scale(0.75)" fill="none" stroke="#666" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">
    <path d="M6.11 1.729c.07-.42.44-.729.86-.729h2.02c.43 0 .79.31.86.729l.17.999c.05.29.24.529.5.679.06.03.11.06.17.1.25.15.56.2.84.1l.95-.35c.4-.15.85 0 1.07.38l1.01 1.747c.21.37.13.839-.2 1.108l-.78.64c-.23.189-.34.479-.33.768v.2c0 .29.11.579.33.769l.78.639c.33.27.42.739.2 1.108l-1.01 1.748c-.21.37-.66.529-1.06.38l-.95-.35a.966.966 0 0 0-.84.1c-.06.03-.11.07-.17.1-.26.14-.45.389-.5.679l-.17.998A.878.878 0 0 1 9 15H6.98a.87.87 0 0 1-.86-.729l-.17-.998a.988.988 0 0 0-.5-.68c-.06-.03-.11-.06-.17-.1a.996.996 0 0 0-.84-.1l-.95.35c-.4.15-.85 0-1.06-.38l-1.01-1.747a.873.873 0 0 1 .2-1.108l.78-.64c.23-.189.34-.479.33-.768v-.2c0-.3-.11-.579-.33-.769l-.78-.639a.861.861 0 0 1-.2-1.108l1.01-1.748c.21-.37.66-.529 1.07-.38l.95.35c.28.1.58.06.84-.1.06-.03.11-.07.17-.1.26-.14.45-.379.5-.678l.15-1Z"/>
    <path d="M10 8c0 1.1-.9 2-2 2s-2-.9-2-2 .9-2 2-2 2 .9 2 2Z"/>
  </g>`,
  'bpmn:SendTask': `<g transform="translate(83,4) scale(0.75)" fill="none" stroke="#666" stroke-width="1.5" stroke-linejoin="round">
    <path d="M1 1h14M13 10 8 5l-5 5M8 6v9"/>
  </g>`,
  'bpmn:ReceiveTask': `<g transform="translate(83,4) scale(0.75)" fill="none" stroke="#666" stroke-width="1.5" stroke-linejoin="round">
    <path d="M1 15h14M13 6l-5 5-5-5M8 10V1"/>
  </g>`,
  'bpmn:CallActivity': `<g transform="translate(83,4) scale(0.75)" fill="none" stroke="#666" stroke-width="1.5" stroke-linejoin="round">
    <path d="M14 10.01H8v4h6v-4Z"/>
    <path d="M5 14H2V2h12v5"/>
  </g>`,
};

function getDragPreviewSvg(type: string): {
  svg: string;
  width: number;
  height: number;
} {
  const task = (bpmnType: string) => ({
    width: 100,
    height: 80,
    svg: `<svg xmlns="http://www.w3.org/2000/svg" width="100" height="80">
      <rect x="1" y="1" width="98" height="78" rx="10" ry="10"
        fill="#fff" stroke="#555" stroke-width="${bpmnType === 'bpmn:CallActivity' ? 2.5 : 1.5}"/>
      <g transform="translate(2,2)">${STATUS_DOT}</g>
      ${TASK_ICONS[bpmnType] ?? ''}
    </svg>`,
  });

  const event = (r: number, sw: number, extra: string, dash?: string) => ({
    width: 36,
    height: 36,
    svg: `<svg xmlns="http://www.w3.org/2000/svg" width="36" height="36">
      <circle cx="18" cy="18" r="${r}" fill="#fff" stroke="#555"
        stroke-width="${sw}"${dash ? ` stroke-dasharray="${dash}"` : ''}/>
      ${extra}
    </svg>`,
  });

  const gateway = (inner: string) => ({
    width: 50,
    height: 50,
    svg: `<svg xmlns="http://www.w3.org/2000/svg" width="50" height="50">
      <polygon points="25,2 48,25 25,48 2,25"
        fill="#fff" stroke="#555" stroke-width="1.5"/>
      ${inner}
    </svg>`,
  });

  switch (type) {
    case 'bpmn:StartEvent':
      return event(16, 1.5, '');
    case 'bpmn:EndEvent':
      return event(15, 2.5, '');
    case 'boundary:error':
      return event(16, 1.5, CAUTION_ICON, '4 2');
    case 'bpmn:UserTask':
    case 'bpmn:ServiceTask':
    case 'bpmn:SendTask':
    case 'bpmn:ReceiveTask':
    case 'bpmn:CallActivity':
      return task(type);
    case 'bpmn:ExclusiveGateway':
      return gateway(`
        <line x1="17" y1="17" x2="33" y2="33" stroke="#666" stroke-width="2"/>
        <line x1="33" y1="17" x2="17" y2="33" stroke="#666" stroke-width="2"/>
      `);
    case 'bpmn:ParallelGateway':
      return gateway(`
        <line x1="25" y1="15" x2="25" y2="35" stroke="#666" stroke-width="2"/>
        <line x1="15" y1="25" x2="35" y2="25" stroke="#666" stroke-width="2"/>
      `);
    default:
      return task(type);
  }
}

export function Palette() {
  const previewRefs = useRef<Map<string, HTMLDivElement>>(new Map());

  useEffect(() => {
    const container = document.createElement('div');
    container.style.position = 'fixed';
    container.style.left = '-9999px';
    container.style.top = '-9999px';
    container.style.pointerEvents = 'none';
    document.body.appendChild(container);

    const svgParser = new DOMParser();
    for (const item of PALETTE_ITEMS) {
      const { svg } = getDragPreviewSvg(item.type);
      const el = document.createElement('div');
      // Parse the (static, hardcoded) SVG markup instead of assigning
      // innerHTML — DOMParser never executes scripts or event handlers.
      const doc = svgParser.parseFromString(svg, 'image/svg+xml');
      el.appendChild(doc.documentElement);
      el.style.display = 'inline-block';
      container.appendChild(el);
      previewRefs.current.set(item.type, el);
    }

    return () => {
      document.body.removeChild(container);
      previewRefs.current.clear();
    };
  }, []);

  const onDragStart = useCallback(
    (event: React.DragEvent, bpmnType: string) => {
      event.dataTransfer.setData('application/bpmn-type', bpmnType);
      event.dataTransfer.effectAllowed = 'move';

      const preview = previewRefs.current.get(bpmnType);
      if (preview) {
        const { width, height } = getDragPreviewSvg(bpmnType);
        event.dataTransfer.setDragImage(preview, width / 2, height / 2);
      }
    },
    [],
  );

  const groups = [...new Set(PALETTE_ITEMS.map((i) => i.group))];

  return (
    <div
      style={{
        width: 160,
        borderRight: '1px solid #e0e0e0',
        padding: '12px 8px',
        overflowY: 'auto',
        background: '#fafafa',
        fontSize: 12,
      }}
    >
      {groups.map((group) => (
        <div key={group} style={{ marginBottom: 12 }}>
          <div
            style={{
              fontWeight: 600,
              color: '#666',
              marginBottom: 6,
              fontSize: 11,
              textTransform: 'uppercase',
              letterSpacing: '0.5px',
            }}
          >
            {group}
          </div>
          {PALETTE_ITEMS.filter((i) => i.group === group).map((item) => (
            <div
              key={item.type}
              draggable
              onDragStart={(e) => onDragStart(e, item.type)}
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 6,
                padding: '6px 8px',
                marginBottom: 2,
                borderRadius: 4,
                cursor: 'grab',
                border: '1px solid transparent',
                transition: 'all 0.15s',
              }}
              onMouseEnter={(e) => {
                (e.currentTarget as HTMLElement).style.background = '#f0f0f0';
                (e.currentTarget as HTMLElement).style.borderColor = '#ddd';
              }}
              onMouseLeave={(e) => {
                (e.currentTarget as HTMLElement).style.background =
                  'transparent';
                (e.currentTarget as HTMLElement).style.borderColor =
                  'transparent';
              }}
            >
              {item.svgIcon ? (
                <span style={{ display: 'inline-flex', flexShrink: 0 }}>
                  {item.svgIcon}
                </span>
              ) : (
                <Icon name={item.icon!} size="small" />
              )}
              <span>{item.label}</span>
            </div>
          ))}
        </div>
      ))}
    </div>
  );
}
