import { CATEGORY_META, ICON_CATEGORY, type IconCategory } from '../../diagram/icons';
import type { Diagram, DiagramEdge, DiagramNode } from '../../diagram/model';
import { usd } from '../../core/format';
import { Icon } from './nodes';

interface Props {
  base: Diagram;
  diagram: Diagram;
  selectedNode?: DiagramNode;
  selectedEdge?: DiagramEdge;
  hidden: string[];
  onRename: (id: string, label: string) => void;
  onNoteText: (id: string, text: string) => void;
  onEdgeLabel: (id: string, label: string) => void;
  onRemoveNode: (id: string) => void;
  onRemoveEdge: (id: string) => void;
  onRestore: (id: string) => void;
}

export function Inspector(props: Props) {
  const { diagram, selectedNode: n, selectedEdge: e } = props;

  if (n && n.type === 'note') {
    return (
      <aside className="mc-inspector">
        <h3>Note</h3>
        <label className="mc-field">
          Text
          <textarea rows={6} value={n.text ?? ''} autoFocus onChange={(ev) => props.onNoteText(n.id, ev.target.value)} />
        </label>
        <button type="button" className="btn danger" onClick={() => props.onRemoveNode(n.id)}>
          Delete note
        </button>
      </aside>
    );
  }

  if (n) {
    const monthly = n.costs.reduce((s, c) => s + c.monthly, 0);
    const category = n.icon ? CATEGORY_META[ICON_CATEGORY[n.icon]] : undefined;
    const group = diagram.groups.find((g) => g.id === n.group);
    return (
      <aside className="mc-inspector">
        <div className="mc-insp-head">
          {n.icon && <Icon kind={n.icon} size={40} />}
          <div>
            <p className="mc-eyebrow">{category?.label ?? 'Component'}</p>
            <h3>{n.label}</h3>
          </div>
        </div>
        <label className="mc-field">
          Label on diagram
          <input value={n.label} onChange={(ev) => props.onRename(n.id, ev.target.value)} />
        </label>
        <dl className="mc-props">
          {n.service && (
            <>
              <dt>Service</dt>
              <dd>
                {n.service}
                {n.thirdParty && <span className="tag">third-party</span>}
              </dd>
            </>
          )}
          {n.purpose && (
            <>
              <dt>Role</dt>
              <dd>{n.purpose}</dd>
            </>
          )}
          {n.sublabel && (
            <>
              <dt>Sizing</dt>
              <dd>{n.sublabel}</dd>
            </>
          )}
          {group && (
            <>
              <dt>Placement</dt>
              <dd>{group.label}</dd>
            </>
          )}
        </dl>
        {n.costs.length > 0 && (
          <div className="mc-costs">
            <h4>
              Estimated cost <strong>{usd(monthly)}/mo</strong>
            </h4>
            <ul>
              {n.costs.map((c) => (
                <li key={c.service + c.detail}>
                  <span>
                    {c.service}
                    <small>{c.detail}</small>
                  </span>
                  <b>{c.monthly === 0 ? 'Included' : usd(c.monthly, { cents: c.monthly < 100 })}</b>
                </li>
              ))}
            </ul>
          </div>
        )}
        {n.id !== 'users' && (
          <button type="button" className="btn" onClick={() => props.onRemoveNode(n.id)}>
            Hide from diagram
          </button>
        )}
      </aside>
    );
  }

  if (e) {
    return (
      <aside className="mc-inspector">
        <h3>Connection</h3>
        <p className="muted small">
          {diagram.nodes.find((x) => x.id === e.source)?.label} → {diagram.nodes.find((x) => x.id === e.target)?.label}
        </p>
        <label className="mc-field">
          Label
          <input value={e.label ?? ''} autoFocus placeholder="e.g. HTTPS, gRPC, events" onChange={(ev) => props.onEdgeLabel(e.id, ev.target.value)} />
        </label>
        <button type="button" className="btn" onClick={() => props.onRemoveEdge(e.id)}>
          Remove connection
        </button>
      </aside>
    );
  }

  const categories = [...new Set(diagram.nodes.filter((x) => x.icon).map((x) => ICON_CATEGORY[x.icon!]))] as IconCategory[];
  const hiddenNodes = props.base.nodes.filter((x) => props.hidden.includes(x.id));
  return (
    <aside className="mc-inspector">
      <p className="mc-eyebrow">Option {diagram.letter}</p>
      <h3>{diagram.title}</h3>
      <p className="mc-total">
        {usd(diagram.totalMonthly)}
        <span>/month estimated</span>
      </p>
      {diagram.unplacedCosts.length > 0 && (
        <div className="mc-costs">
          <h4>Not shown as a box</h4>
          <ul>
            {diagram.unplacedCosts.map((c) => (
              <li key={c.service}>
                <span>{c.service}</span>
                <b>{c.monthly === 0 ? 'Included' : usd(c.monthly)}</b>
              </li>
            ))}
          </ul>
        </div>
      )}
      <h4>Legend</h4>
      <ul className="mc-legend">
        {categories.map((c) => (
          <li key={c}>
            <span style={{ background: CATEGORY_META[c].color }} />
            {CATEGORY_META[c].label}
          </li>
        ))}
        <li>
          <span className="tp" />
          Third-party service
        </li>
      </ul>
      {hiddenNodes.length > 0 && (
        <>
          <h4>Hidden components</h4>
          <ul className="mc-hidden">
            {hiddenNodes.map((x) => (
              <li key={x.id}>
                {x.label}
                <button type="button" className="link-btn" onClick={() => props.onRestore(x.id)}>
                  Restore
                </button>
              </li>
            ))}
          </ul>
        </>
      )}
      <h4>Tips</h4>
      <ul className="mc-tips">
        <li>Drag components to rearrange; containers resize to fit.</li>
        <li>Drag from a component's edge dot to another component to add a connection.</li>
        <li>Select something and press Delete to hide it; Ctrl/⌘+Z undoes.</li>
        <li>Your layout is saved in this browser and used in the proposal.</li>
      </ul>
    </aside>
  );
}
