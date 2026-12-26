import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Background,
  BackgroundVariant,
  ConnectionMode,
  ControlButton,
  Controls,
  MarkerType,
  MiniMap,
  ReactFlow,
  ReactFlowProvider,
  useReactFlow,
  type Connection,
  EdgeChangeset,
  NodeChangeset,
} from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import type { Proposal } from '../../core/engine';
import { usd } from '../../core/format';
import { renderDrawio } from '../../diagram/drawio';
import { iconColor } from '../../diagram/icons';
import {
  applyOverrides,
  buildDiagram,
  diagramKey,
  groupBounds,
  hasOverrides,
  nodeRect,
  type DiagramOverrides,
} from '../../diagram/model';
import { renderDiagramSvg } from '../../diagram/svg';
import { download, fileSlug } from '../state';
import { Inspector } from './Inspector';
import { edgeTypes, nodeTypes, type FlowEdge, type FlowNode } from './nodes';
import { svgToPng, type OverridesMap } from './storage';
import './canvas.css';

interface Props {
  proposal: Proposal;
  overrides: OverridesMap;
  onChange: (key: string, next: DiagramOverrides) => void;
  initialLetter?: string;
  onClose: () => void;
}

export function DiagramWorkspace(props: Props) {
  return (
    <ReactFlowProvider>
      <Workspace {...props} />
    </ReactFlowProvider>
  );
}

type Selection = { kind: 'node' | 'edge'; id: string } | null;

function miniMapColor(n: FlowNode): string {
  if (n.type === 'container') return 'transparent';
  if (n.type === 'note') return '#f5e08a';
  return iconColor(n.data.node.icon ?? 'container');
}
const HISTORY_LIMIT = 60;
/** Fixed pixel margin so edge labels and outer containers never touch the viewport edge. */
const FIT_PADDING = { x: '48px', y: '36px' } as const;

function Workspace({ proposal, overrides, onChange, initialLetter, onClose }: Props) {
  const req = proposal.requirements;
  const [index, setIndex] = useState(() => Math.max(0, proposal.options.findIndex((o) => o.letter === initialLetter)));
  const option = proposal.options[Math.min(index, proposal.options.length - 1)]!;
  const base = useMemo(() => buildDiagram(option, req), [option, req]);
  const key = base.key;
  const ov = useMemo(() => overrides[key] ?? {}, [overrides, key]);
  const [live, setLive] = useState<Record<string, { x: number; y: number }>>({});
  const [selection, setSelection] = useState<Selection>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [showMap, setShowMap] = useState(false);
  const history = useRef<Record<string, DiagramOverrides[]>>({});
  const lastMerge = useRef<{ key: string; at: number } | null>(null);
  const wrapper = useRef<HTMLDivElement>(null);
  const flow = useReactFlow<FlowNode, FlowEdge>();

  /**
   * Saves an edit and records an undo step. Edits sharing a `mergeKey` within a short window (e.g.
   * keystrokes in one label field) collapse into a single step.
   */
  const commit = useCallback(
    (next: DiagramOverrides, mergeKey?: string) => {
      const now = Date.now();
      const merge = mergeKey && lastMerge.current?.key === `${key}|${mergeKey}` && now - lastMerge.current.at < 1500;
      if (!merge) {
        const stack = (history.current[key] ??= []);
        stack.push(ov);
        if (stack.length > HISTORY_LIMIT) stack.shift();
      }
      lastMerge.current = mergeKey ? { key: `${key}|${mergeKey}`, at: now } : null;
      onChange(key, next);
    },
    [key, ov, onChange],
  );
  const undo = useCallback(() => {
    const prev = history.current[key]?.pop();
    if (prev) onChange(key, prev);
  }, [key, onChange]);

  const effective = useMemo(() => applyOverrides(base, ov), [base, ov]);
  // While dragging, positions live here so containers resize in real time; they are committed on drop.
  const diagram = useMemo(
    () => (Object.keys(live).length ? { ...effective, nodes: effective.nodes.map((n) => (live[n.id] ? { ...n, ...live[n.id] } : n)) } : effective),
    [effective, live],
  );

  const nodes: FlowNode[] = useMemo(() => {
    const depth = (id: string | undefined): number => {
      const g = diagram.groups.find((x) => x.id === id);
      return g ? 1 + depth(g.parent) : 0;
    };
    const containers: FlowNode[] = [...groupBounds(diagram)].map(([gid, r]) => ({
      id: `group:${gid}`,
      type: 'container',
      position: { x: r.x, y: r.y },
      width: r.w,
      height: r.h,
      data: { group: diagram.groups.find((g) => g.id === gid)! },
      draggable: false,
      selectable: false,
      deletable: false,
      focusable: false,
      connectable: false,
      zIndex: -100 + depth(gid),
    }));
    const items: FlowNode[] = diagram.nodes.map((n) => {
      const r = nodeRect(n);
      return {
        id: n.id,
        type: n.type === 'note' ? 'note' : 'service',
        position: { x: n.x, y: n.y },
        width: r.w,
        height: r.h,
        data: { node: n },
        selected: selection?.kind === 'node' && selection.id === n.id,
        deletable: n.id !== 'users',
      } as FlowNode;
    });
    return [...containers, ...items];
  }, [diagram, selection]);

  const edges: FlowEdge[] = useMemo(
    () =>
      diagram.edges.map((e) => ({
        id: e.id,
        source: e.source,
        target: e.target,
        type: 'floating' as const,
        label: e.label,
        data: { dashed: e.dashed, userAdded: e.userAdded },
        markerEnd: { type: MarkerType.ArrowClosed, color: '#7b8598', width: 16, height: 16 },
        selected: selection?.kind === 'edge' && selection.id === e.id,
      })),
    [diagram, selection],
  );

  // Refit when switching options.
  useEffect(() => {
    setSelection(null);
    setLive({});
    const t = requestAnimationFrame(() => void flow.fitView({ padding: FIT_PADDING, duration: 250 }));
    return () => cancelAnimationFrame(t);
  }, [key, flow]);

  const onNodesChange = useCallback((changes: NodeChangeset<FlowNode>) => {
    const moved: Record<string, { x: number; y: number }> = {};
    for (const c of changes) {
      if (c.type === 'position' && c.position && c.dragging) moved[c.id] = c.position;
      if (c.type === 'select') setSelection((s) => (c.selected ? { kind: 'node', id: c.id } : s?.id === c.id ? null : s));
    }
    if (Object.keys(moved).length) setLive((prev) => ({ ...prev, ...moved }));
  }, []);

  const onNodeDragStop = useCallback(
    (_: unknown, __: FlowNode, dragged: FlowNode[]) => {
      const positions = { ...(ov.positions ?? {}) };
      for (const n of dragged) positions[n.id] = { x: Math.round(n.position.x), y: Math.round(n.position.y) };
      commit({ ...ov, positions });
      setLive({});
    },
    [ov, commit],
  );

  const onEdgesChange = useCallback((changes: EdgeChangeset<FlowEdge>) => {
    for (const c of changes) {
      if (c.type === 'select') setSelection((s) => (c.selected ? { kind: 'edge', id: c.id } : s?.id === c.id ? null : s));
    }
  }, []);

  const removeNodes = useCallback(
    (ids: string[]) => {
      const noteIds = new Set((ov.notes ?? []).map((n) => n.id));
      const notes = (ov.notes ?? []).filter((n) => !ids.includes(n.id));
      const hidden = [...new Set([...(ov.hidden ?? []), ...ids.filter((id) => !noteIds.has(id))])];
      commit({ ...ov, hidden, notes });
      setSelection(null);
    },
    [ov, commit],
  );

  const removeEdges = useCallback(
    (ids: string[]) => {
      const userIds = new Set((ov.edges ?? []).map((e) => e.id));
      commit({
        ...ov,
        edges: (ov.edges ?? []).filter((e) => !ids.includes(e.id)),
        removedEdges: [...new Set([...(ov.removedEdges ?? []), ...ids.filter((id) => !userIds.has(id))])],
      });
      setSelection(null);
    },
    [ov, commit],
  );

  const onConnect = useCallback(
    (c: Connection) => {
      if (!c.source || !c.target || c.source === c.target) return;
      const id = `user:${c.source}->${c.target}:${Date.now().toString(36)}`;
      commit({ ...ov, edges: [...(ov.edges ?? []), { id, source: c.source, target: c.target }] });
      setSelection({ kind: 'edge', id });
    },
    [ov, commit],
  );

  const addNote = () => {
    const box = wrapper.current?.getBoundingClientRect();
    const p = box ? flow.screenToFlowPosition({ x: box.left + box.width / 2, y: box.top + box.height / 3 }) : { x: 0, y: 0 };
    const id = `note-${Date.now().toString(36)}`;
    commit({ ...ov, notes: [...(ov.notes ?? []), { id, text: '', x: Math.round(p.x - 90), y: Math.round(p.y - 45) }] });
    setSelection({ kind: 'node', id });
  };

  const setLabel = (id: string, label: string) => commit({ ...ov, labels: { ...(ov.labels ?? {}), [id]: label } }, `label:${id}`);

  // Ctrl/⌘+Z undo; Escape closes when nothing is selected. Ignored while typing in a field.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable)) return;
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        undo();
      } else if (e.key === 'Escape') {
        if (selection) setSelection(null);
        else onClose();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [undo, selection, onClose]);

  const baseName = fileSlug(`${req.project.client}-${req.project.name}`);
  const exportSvg = () =>
    download(`${baseName}-option-${option.letter.toLowerCase()}.svg`, renderDiagramSvg(effective, { title: true, legend: true }), 'image/svg+xml');
  const exportPng = async () => {
    setBusy('png');
    try {
      const blob = await svgToPng(renderDiagramSvg(effective, { title: true, legend: true }), 2);
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `${baseName}-option-${option.letter.toLowerCase()}.png`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } finally {
      setBusy(null);
    }
  };
  const exportDrawio = () => {
    const all = proposal.options.map((o) => applyOverrides(buildDiagram(o, req), overrides[diagramKey(o)]));
    download(`${baseName}.drawio`, renderDrawio(all), 'application/vnd.jgraph.mxfile');
  };

  const selectedNode = selection?.kind === 'node' ? diagram.nodes.find((n) => n.id === selection.id) : undefined;
  const selectedEdge = selection?.kind === 'edge' ? diagram.edges.find((e) => e.id === selection.id) : undefined;
  const edited = hasOverrides(ov);

  return (
    <div className="mc-workspace" role="dialog" aria-modal="true" aria-label="Architecture canvas">
      <header className="mc-bar">
        <div className="mc-tabs" role="tablist" aria-label="Architecture options">
          {proposal.options.map((o, i) => (
            <button
              key={o.letter}
              type="button"
              role="tab"
              aria-selected={i === index}
              className={`mc-tab${i === index ? ' active' : ''}`}
              style={{ ['--c' as string]: o.provider.color }}
              onClick={() => setIndex(i)}
            >
              <span className="mc-tab-letter">{o.letter}</span>
              <span className="mc-tab-text">
                {o.title}
                <small>
                  {o.roleTitle} · {usd(o.cost.monthly)}/mo
                </small>
              </span>
            </button>
          ))}
        </div>
        <div className="btn-row">
          <button type="button" className="btn" onClick={addNote} title="Add a sticky note">
            + Note
          </button>
          <button type="button" className="btn" onClick={undo} disabled={!history.current[key]?.length} title="Undo (Ctrl/⌘+Z)">
            Undo
          </button>
          <button type="button" className="btn" onClick={() => commit({})} disabled={!edited} title="Discard your edits to this option and restore the generated layout">
            Reset layout
          </button>
          <span className="mc-sep" />
          <button type="button" className="btn" onClick={() => void exportPng()} disabled={busy === 'png'}>
            PNG
          </button>
          <button type="button" className="btn" onClick={exportSvg}>
            SVG
          </button>
          <button type="button" className="btn primary" onClick={exportDrawio} title="Editable file for draw.io / diagrams.net, one page per option, with official AWS and Azure icons">
            Open in draw.io
          </button>
          <button type="button" className="btn ghost" onClick={onClose} aria-label="Close canvas">
            Close
          </button>
        </div>
      </header>
      <div className="mc-body">
        <div className="mc-canvas" ref={wrapper}>
          <ReactFlow<FlowNode, FlowEdge>
            nodes={nodes}
            edges={edges}
            nodeTypes={nodeTypes}
            edgeTypes={edgeTypes}
            onNodesChange={onNodesChange}
            onEdgesChange={onEdgesChange}
            onNodeDragStop={onNodeDragStop}
            onNodesDelete={(ns) => removeNodes(ns.map((n) => n.id))}
            onEdgesDelete={(es) => removeEdges(es.map((e) => e.id))}
            onConnect={onConnect}
            onPaneClick={() => setSelection(null)}
            connectionMode={ConnectionMode.Loose}
            deleteKeyCode={['Backspace', 'Delete']}
            snapToGrid
            snapGrid={[10, 10]}
            minZoom={0.15}
            maxZoom={2.5}
            fitView
            fitViewOptions={{ padding: FIT_PADDING }}
            proOptions={{ hideAttribution: false }}
          >
            <Background variant={BackgroundVariant.Dots} gap={20} size={1.2} color="#c9d0dc" />
            <Controls showInteractive={false}>
              <ControlButton onClick={() => setShowMap((v) => !v)} title={showMap ? 'Hide minimap' : 'Show minimap'} aria-pressed={showMap}>
                <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden>
                  <rect x="3" y="5" width="18" height="14" rx="2" />
                  <rect x="12" y="11" width="6" height="5" />
                </svg>
              </ControlButton>
            </Controls>
            {showMap && (
            <MiniMap<FlowNode>
              pannable
              zoomable
              nodeColor={miniMapColor}
              nodeStrokeColor={(n) => (n.type === 'container' ? '#c2c8d3' : 'transparent')}
              maskColor="rgba(240,243,247,0.7)"
            />
            )}
          </ReactFlow>
          {edited && <div className="mc-edited">Edited layout · saved in this browser</div>}
        </div>
        <Inspector
          base={base}
          diagram={diagram}
          selectedNode={selectedNode}
          selectedEdge={selectedEdge}
          hidden={ov.hidden ?? []}
          onRename={setLabel}
          onNoteText={(id, text) => commit({ ...ov, notes: (ov.notes ?? []).map((n) => (n.id === id ? { ...n, text } : n)) }, `note:${id}`)}
          onEdgeLabel={(id, label) => setLabel(`edge:${id}`, label)}
          onRemoveNode={(id) => removeNodes([id])}
          onRemoveEdge={(id) => removeEdges([id])}
          onRestore={(id) => commit({ ...ov, hidden: (ov.hidden ?? []).filter((h) => h !== id) })}
        />
      </div>
    </div>
  );
}
