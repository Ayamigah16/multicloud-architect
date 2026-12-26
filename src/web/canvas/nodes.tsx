import { memo } from 'react';
import { BaseEdge, EdgeLabelRenderer, Handle, Position, useInternalNode, type EdgeProps, type Node, type NodeProps, type Edge } from '@xyflow/react';
import { iconTile, type IconKind } from '../../diagram/icons';
import { edgeEnds, orthogonalPath, type DiagramGroup, type DiagramNode } from '../../diagram/model';
import { usd } from '../../core/format';

export type ServiceNodeData = { node: DiagramNode };
export type ContainerNodeData = { group: DiagramGroup };
export type ServiceFlowNode = Node<ServiceNodeData, 'service'>;
export type NoteFlowNode = Node<ServiceNodeData, 'note'>;
export type ContainerFlowNode = Node<ContainerNodeData, 'container'>;
export type FlowNode = ServiceFlowNode | NoteFlowNode | ContainerFlowNode;
export type FlowEdge = Edge<{ dashed?: boolean; userAdded?: boolean; label?: string }, 'floating'>;

/** Icon markup comes from our own static glyph table (no user input), so injecting it is safe. */
export function Icon({ kind, size = 48, thirdParty = false }: { kind: IconKind; size?: number; thirdParty?: boolean }) {
  const pad = thirdParty ? 4 : 0;
  return (
    <svg
      width={size + pad * 2}
      height={size + pad * 2}
      viewBox={`${-pad} ${-pad} ${size + pad * 2} ${size + pad * 2}`}
      aria-hidden
      dangerouslySetInnerHTML={{ __html: iconTile(kind, 0, 0, size, { thirdParty }) }}
    />
  );
}

const HANDLES = [Position.Top, Position.Right, Position.Bottom, Position.Left];

function Handles() {
  // Loose connection mode lets any handle start or end a connection; edges themselves are routed
  // from node geometry (see FloatingEdge), so handle placement only matters for drawing new links.
  return (
    <>
      {HANDLES.map((p) => (
        <Handle key={p} type="source" position={p} id={p} className="mc-handle" />
      ))}
    </>
  );
}

export const ServiceNodeView = memo(function ServiceNodeView({ data, selected }: NodeProps<ServiceFlowNode>) {
  const n = data.node;
  const monthly = n.costs.reduce((s, c) => s + c.monthly, 0);
  return (
    <div className={`mc-node${selected ? ' selected' : ''}${n.thirdParty ? ' third-party' : ''}`} title={n.service ?? n.label}>
      <Handles />
      <div className="mc-tile">
        <Icon kind={n.icon ?? 'container'} thirdParty={n.thirdParty} />
        {monthly > 0 && <span className="mc-cost">{usd(monthly)}</span>}
      </div>
      <div className="mc-label">{n.label}</div>
      {n.sublabel && <div className="mc-sub">{n.sublabel}</div>}
      {n.thirdParty && <div className="mc-tp">third-party</div>}
    </div>
  );
});

export const NoteNodeView = memo(function NoteNodeView({ data, selected }: NodeProps<NoteFlowNode>) {
  return (
    <div className={`mc-note${selected ? ' selected' : ''}`}>
      <Handles />
      {data.node.text?.trim() ? data.node.text : <span className="mc-placeholder">Empty note — edit in the panel</span>}
    </div>
  );
});

export const ContainerNodeView = memo(function ContainerNodeView({ data }: NodeProps<ContainerFlowNode>) {
  const g = data.group;
  return (
    <div className={`mc-group kind-${g.kind}`} style={{ borderColor: g.stroke, borderStyle: g.dashed ? 'dashed' : 'solid' }}>
      <div className="mc-group-title">
        <span className="mc-group-badge" style={{ background: g.stroke }} />
        {g.label}
      </div>
    </div>
  );
});

/**
 * Edge routed from the live geometry of both nodes with the same orthogonal router as the static
 * SVG and draw.io exports, so the canvas matches the exported diagrams exactly.
 */
export function FloatingEdge({ id, source, target, data, markerEnd, selected, label }: EdgeProps<FlowEdge>) {
  const a = useInternalNode<FlowNode>(source);
  const b = useInternalNode<FlowNode>(target);
  if (!a || !b) return null;
  const toModel = (n: typeof a) => ({
    x: n.internals.positionAbsolute.x,
    y: n.internals.positionAbsolute.y,
    type: n.type === 'note' ? ('note' as const) : ('service' as const),
  });
  const { d, labelX, labelY } = orthogonalPath(edgeEnds(toModel(a) as DiagramNode, toModel(b) as DiagramNode));
  return (
    <>
      <BaseEdge
        id={id}
        path={d}
        markerEnd={markerEnd}
        interactionWidth={16}
        style={{
          stroke: selected ? '#1f6feb' : '#7b8598',
          strokeWidth: selected ? 2.2 : 1.5,
          strokeDasharray: data?.dashed ? '5 4' : undefined,
        }}
      />
      {label ? (
        <EdgeLabelRenderer>
          <div
            className={`mc-edge-label nodrag nopan${selected ? ' selected' : ''}`}
            style={{ transform: `translate(-50%, -50%) translate(${labelX}px, ${labelY}px)` }}
          >
            {label}
          </div>
        </EdgeLabelRenderer>
      ) : null}
    </>
  );
}

export const nodeTypes = { service: ServiceNodeView, note: NoteNodeView, container: ContainerNodeView };
export const edgeTypes = { floating: FloatingEdge };
