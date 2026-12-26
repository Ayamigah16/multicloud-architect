import { useMemo, useState } from 'react';
import type { ArchitectureOption, Proposal } from '../../core/engine';
import { applyOverrides, buildDiagram, diagramKey, type DiagramOverrides } from '../../diagram/model';
import { renderDiagramSvg } from '../../diagram/svg';
import { pct, usd, usdRange, num } from '../../core/format';

interface Props {
  proposal: Proposal;
  onPreview: () => void;
  onDownload: (format: 'html' | 'md' | 'json') => void;
  onPrint: () => void;
  onOpenCanvas: (letter: string) => void;
  onOpenTerraform: (letter: string) => void;
  /** Terraform is not in the current plan: the buttons open the upgrade prompt instead. */
  terraformLocked?: boolean;
  diagrams: Record<string, DiagramOverrides>;
}

export function Results({ proposal, onPreview, onDownload, onPrint, onOpenCanvas, onOpenTerraform, terraformLocked, diagrams }: Props) {
  const [showAll, setShowAll] = useState(false);
  const budget = proposal.requirements.budget.monthlyUsd;
  return (
    <div className="results">
      <div className="card actions">
        <div>
          <strong>{proposal.options.length} option{proposal.options.length === 1 ? '' : 's'}</strong>
          <span className="muted"> from {proposal.evaluated.length} designs evaluated</span>
        </div>
        <div className="btn-row">
          <button type="button" className="btn primary" onClick={onPreview} disabled={!proposal.options.length}>
            Preview proposal
          </button>
          <button
            type="button"
            className="btn"
            onClick={() => onOpenCanvas(proposal.options[0]?.letter ?? 'A')}
            disabled={!proposal.options.length}
            title="Interactive architecture diagrams — rearrange, annotate, export PNG/SVG or open in draw.io"
          >
            Architecture canvas
          </button>
          <button
            type="button"
            className="btn"
            onClick={() => onOpenTerraform(proposal.options[0]?.letter ?? 'A')}
            disabled={!proposal.options.length}
            title={terraformLocked ? 'Terraform export is part of the Pro plan' : 'Preview and download Terraform for each option'}
          >
            Terraform{terraformLocked && <span className="pro-tag">Pro</span>}
          </button>
          <button type="button" className="btn" onClick={onPrint} disabled={!proposal.options.length} title="Opens the print dialog — choose “Save as PDF”">
            PDF
          </button>
          <button type="button" className="btn" onClick={() => onDownload('html')}>
            HTML
          </button>
          <button type="button" className="btn" onClick={() => onDownload('md')} title="Markdown with Mermaid diagrams — paste into Notion, Confluence or Google Docs">
            Markdown
          </button>
          <button type="button" className="btn" onClick={() => onDownload('json')} title="Full proposal data">
            JSON
          </button>
        </div>
      </div>

      {proposal.warnings.length > 0 && (
        <div className="card warn" role="status">
          <strong>Points to validate</strong>
          <ul>
            {proposal.warnings.map((w) => (
              <li key={w}>{w}</li>
            ))}
          </ul>
        </div>
      )}

      {proposal.options.map((o) => (
        <OptionCard
          key={o.letter}
          option={o}
          budget={budget}
          proposal={proposal}
          overrides={diagrams[diagramKey(o)]}
          onOpenCanvas={() => onOpenCanvas(o.letter)}
          onOpenTerraform={() => onOpenTerraform(o.letter)}
          terraformLocked={terraformLocked}
        />
      ))}

      {proposal.rejected.length > 0 && (
        <div className="card">
          <h3 className="card-title">Excluded</h3>
          <ul className="rejected">
            {proposal.rejected.map((r) => (
              <li key={r.subject}>
                <strong>{r.subject}</strong> — {r.reason}
              </li>
            ))}
          </ul>
        </div>
      )}

      <div className="card">
        <button type="button" className="link-btn" onClick={() => setShowAll((v) => !v)} aria-expanded={showAll}>
          {showAll ? 'Hide' : 'Show'} all {proposal.evaluated.length} designs evaluated
        </button>
        {showAll && (
          <table className="mini">
            <thead>
              <tr>
                <th>Provider</th>
                <th>Model</th>
                <th className="num">Monthly</th>
                <th className="num">Fit</th>
              </tr>
            </thead>
            <tbody>
              {proposal.evaluated.map((e) => (
                <tr key={`${e.provider}-${e.pattern}`} className={e.selected ? 'sel' : ''}>
                  <td>{e.provider}</td>
                  <td>{e.pattern}</td>
                  <td className="num">{usd(e.monthly)}</td>
                  <td className="num">{e.overall}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
      <p className="muted small privacy">
        Everything runs in your browser — requirements and proposals never leave this device. Pricing data {proposal.pricingAsOf}.
      </p>
    </div>
  );
}

interface CardProps {
  option: ArchitectureOption;
  budget: number;
  proposal: Proposal;
  overrides?: DiagramOverrides;
  onOpenCanvas: () => void;
  onOpenTerraform: () => void;
  terraformLocked?: boolean;
}

function OptionCard({ option: o, budget, proposal, overrides, onOpenCanvas, onOpenTerraform, terraformLocked }: CardProps) {
  const over = o.budgetRatio > 1;
  // Our SVG renderer escapes every label, so the markup is safe to inject.
  const thumbnail = useMemo(
    () => renderDiagramSvg(applyOverrides(buildDiagram(o, proposal.requirements), overrides), { idPrefix: `thumb-${o.letter}` }),
    [o, proposal.requirements, overrides],
  );
  return (
    <article className="card option" style={{ ['--provider' as string]: o.provider.color }}>
      <header>
        <span className="letter">{o.letter}</span>
        <div>
          <p className="role">{o.roleTitle}</p>
          <h3>{o.title}</h3>
        </div>
        <div className="fit" title="Weighted fit score">
          <strong>{o.scores.overall}</strong>
          <small>fit</small>
        </div>
      </header>
      <button type="button" className="thumb" onClick={onOpenCanvas} title="Open in the architecture canvas" aria-label={`Open option ${o.letter} diagram in the canvas`}>
        <span className="thumb-svg" dangerouslySetInnerHTML={{ __html: thumbnail }} />
        <span className="thumb-cta">Open diagram ↗</span>
      </button>
      <div className="card-links">
        <button type="button" className="link-btn" onClick={onOpenCanvas}>
          Diagram
        </button>
        <button type="button" className="link-btn" onClick={onOpenTerraform}>
          Terraform code{terraformLocked && <span className="pro-tag">Pro</span>}
        </button>
      </div>
      <div className="cost">
        <div>
          <strong>{usd(o.cost.monthly)}</strong>
          <span className="muted">/month</span>
        </div>
        <span className="muted small">
          {usdRange(o.cost.monthlyLow, o.cost.monthlyHigh)} ·{' '}
          {o.cost.commitmentSavingsMonthly > 0 ? `${usd(o.cost.committedMonthly)} with 1-yr commit` : 'no commitment discount'}
        </span>
      </div>
      <div className="meter" aria-label={`${pct(o.budgetRatio)} of ${usd(budget)} budget`}>
        <div className={over ? 'over' : ''} style={{ width: `${Math.min(100, o.budgetRatio * 100)}%` }} />
      </div>
      <p className={`small ${over ? 'bad' : 'muted'}`}>{over ? `${pct(o.budgetRatio - 1)} over budget` : `${pct(o.budgetRatio)} of budget`}</p>
      <dl className="facts">
        <div>
          <dt>Security</dt>
          <dd>{o.security.rating}</dd>
        </div>
        <div>
          <dt>Lock-in</dt>
          <dd>{o.operations.lockIn}</dd>
        </div>
        <div>
          <dt>Ops burden</dt>
          <dd>{o.operations.opsBurden}</dd>
        </div>
        <div>
          <dt>Effort</dt>
          <dd>{num(o.effort.personWeeks)} p-wks</dd>
        </div>
      </dl>
      <p className="rationale">{o.rationale}</p>
      <div className="procon">
        <ul className="pros">
          {o.pros.slice(0, 3).map((p) => (
            <li key={p}>{p}</li>
          ))}
        </ul>
        <ul className="cons">
          {o.cons.slice(0, 3).map((c) => (
            <li key={c}>{c}</li>
          ))}
        </ul>
      </div>
    </article>
  );
}
