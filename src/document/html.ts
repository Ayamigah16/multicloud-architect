import type { ArchitectureOption, Proposal } from '../core/engine';
import { formatDate, num, pct, usd, usdRange } from '../core/format';
import { SCORE_LABELS, type ScoreDimension } from '../core/scoring';
import { applyOverrides, buildDiagram, diagramKey, type DiagramOverrides } from '../diagram/model';
import { renderDiagramSvg } from '../diagram/svg';
import { escapeXml as esc } from '../diagram/text';
import { DISCLAIMER, budgetUsage, executiveSummary, nextSteps, preparedBy, requirementRows } from './narrative';

const SCORE_DIMENSIONS: ScoreDimension[] = ['cost', 'security', 'teamFit', 'portability', 'speed', 'scaleFit'];
const STATUS_LABEL = { full: 'Supported', limited: 'Limited', none: 'Not supported' } as const;

export interface HtmlOptions {
  /** Canvas edits per option (keyed by `provider:pattern`), so the proposal shows the diagrams as arranged. */
  diagrams?: Record<string, DiagramOverrides>;
}

/** Renders a self-contained, print-ready HTML proposal (open in a browser and Print → Save as PDF). */
export function renderHtml(p: Proposal, opts: HtmlOptions = {}): string {
  const r = p.requirements;
  const accent = r.branding.accentColor;
  const title = `${r.project.name} — Cloud Architecture Proposal`;
  const sections: string[] = [
    cover(p),
    contents(p),
    section('summary', '1. Executive summary', summary(p)),
    section('requirements', '2. Requirements & objectives', requirements(p)),
    ...p.options.map((o, i) => optionSection(p, o, i + 3, opts)),
  ];
  const n = p.options.length + 3;
  if (p.options.length > 1) sections.push(section('comparison', `${n}. Side-by-side comparison`, comparison(p)));
  const m = p.options.length > 1 ? n + 1 : n;
  sections.push(section('next-steps', `${m}. Recommendation & next steps`, recommendation(p)));
  sections.push(section('appendix-a', 'Appendix A — Designs evaluated', appendixA(p)));
  sections.push(section('appendix-b', 'Appendix B — Assumptions & methodology', appendixB(p)));

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)}</title>
<meta name="generator" content="multicloud-architect ${esc(p.engineVersion)}">
<style>${styles(accent)}</style>
</head>
<body>
<main class="doc">
${sections.join('\n')}
<footer class="disclaimer"><strong>Important:</strong> ${esc(DISCLAIMER)}</footer>
</main>
</body>
</html>`;
}

function section(id: string, heading: string, body: string): string {
  return `<section id="${id}" class="section"><h2>${esc(heading)}</h2>${body}</section>`;
}

function cover(p: Proposal): string {
  const r = p.requirements;
  const c = r.consultant;
  return `<section class="cover">
  <div class="cover-band"></div>
  <p class="eyebrow">Cloud Architecture Proposal</p>
  <h1>${esc(r.project.name)}</h1>
  <p class="cover-sub">Prepared for <strong>${esc(r.project.client)}</strong></p>
  <dl class="cover-meta">
    <div><dt>Prepared by</dt><dd>${esc(preparedBy(p))}${c.email ? `<br><span class="muted">${esc(c.email)}</span>` : ''}</dd></div>
    <div><dt>Date</dt><dd>${esc(formatDate(p.generatedAt))}</dd></div>
    <div><dt>Reference</dt><dd>${esc(p.id)}</dd></div>
    <div><dt>Options</dt><dd>${p.options.length} architecture option${p.options.length === 1 ? '' : 's'}</dd></div>
  </dl>
  <p class="confidential">Confidential — prepared for the exclusive use of ${esc(r.project.client)}.</p>
</section>`;
}

function contents(p: Proposal): string {
  const items = [
    ['summary', 'Executive summary'],
    ['requirements', 'Requirements & objectives'],
    ...p.options.map((o) => [`option-${o.letter.toLowerCase()}`, `Option ${o.letter}: ${o.title}`]),
    ...(p.options.length > 1 ? [['comparison', 'Side-by-side comparison']] : []),
    ['next-steps', 'Recommendation & next steps'],
  ];
  return `<nav class="toc section"><h2>Contents</h2><ol>${items
    .map(([id, label]) => `<li><a href="#${id}">${esc(label!)}</a></li>`)
    .join('')}</ol>
  <p class="muted small">Appendices: A — Designs evaluated · B — Assumptions & methodology</p></nav>`;
}

function summary(p: Proposal): string {
  const paras = executiveSummary(p)
    .map((t) => `<p>${esc(t)}</p>`)
    .join('');
  const warn = p.warnings.length
    ? `<div class="callout warn"><strong>Points to validate</strong><ul>${p.warnings.map((w) => `<li>${esc(w)}</li>`).join('')}</ul></div>`
    : '';
  if (p.options.length === 0) return paras + warn;
  const rows = p.options
    .map(
      (o) => `<tr${o.letter === 'A' ? ' class="hl"' : ''}>
  <td><span class="pill" style="--c:${o.provider.color}">${o.letter}</span></td>
  <td><strong>${esc(o.title)}</strong><br><span class="muted small">${esc(o.roleTitle)}</span></td>
  <td class="num">${usd(o.cost.monthly)}<br><span class="muted small">${usdRange(o.cost.monthlyLow, o.cost.monthlyHigh)}</span></td>
  <td class="num">${usd(o.cost.committedMonthly)}</td>
  <td class="num">${o.scores.overall}/100</td>
  <td>${esc(o.security.rating)}</td>
  <td class="num">${num(o.effort.personWeeks)} p-wks</td>
</tr>`,
    )
    .join('');
  return `${paras}
<table class="grid summary-table">
<thead><tr><th></th><th>Option</th><th class="num">Est. monthly</th><th class="num">With 1-yr commit</th><th class="num">Fit score</th><th>Security</th><th class="num">Implementation</th></tr></thead>
<tbody>${rows}</tbody>
</table>
${warn}`;
}

function requirements(p: Proposal): string {
  const rows = requirementRows(p)
    .map(([k, v]) => `<tr><th scope="row">${esc(k)}</th><td>${esc(v)}</td></tr>`)
    .join('');
  return `<p>The options in this proposal were designed against the following requirements, as captured during initial conversations with ${esc(
    p.requirements.project.client,
  )}. Any change to these inputs may change the recommendation.</p>
<table class="kv">${rows}</table>`;
}

function optionSection(p: Proposal, o: ArchitectureOption, n: number, opts: HtmlOptions): string {
  const lines = o.cost.lines
    .map(
      (l) => `<tr>
  <td>${esc(l.category)}</td>
  <td>${esc(l.service)}${l.thirdParty ? ' <span class="tag">third-party</span>' : ''}<br><span class="muted small">${esc(l.detail)}</span></td>
  <td class="num">${l.monthly === 0 ? '<span class="muted">Included</span>' : usd(l.monthly, { cents: l.monthly < 100 })}</td>
</tr>`,
    )
    .join('');

  const budgetPct = Math.min(100, o.budgetRatio * 100);
  const over = o.budgetRatio > 1;

  const compliance = o.security.compliance.length
    ? `<table class="grid compact"><thead><tr><th>Framework</th><th>Provider status</th><th>Notes</th></tr></thead><tbody>${o.security.compliance
        .map(
          (c) =>
            `<tr><td>${esc(c.label)}</td><td><span class="status ${c.status}">${STATUS_LABEL[c.status]}</span></td><td>${esc(c.note)}</td></tr>`,
        )
        .join('')}</tbody></table>`
    : '<p class="muted">No specific compliance frameworks were requested.</p>';

  const tradeoffs = o.security.tradeoffs
    .map((t) => `<tr><td>${esc(t.risk)}</td><td>${esc(t.mitigation)}</td></tr>`)
    .join('');

  const fees = o.effort.fees
    ? `<p>At a day rate of ${usd(o.effort.fees.dailyRate)}, professional services are estimated at <strong>${usd(
        o.effort.fees.expected,
      )}</strong> (range ${usdRange(o.effort.fees.low, o.effort.fees.high)})${
        p.requirements.budget.implementationUsd > 0
          ? ` against an implementation budget of ${usd(p.requirements.budget.implementationUsd)}`
          : ''
      }.</p>`
    : '';

  return `<section id="option-${o.letter.toLowerCase()}" class="section option" style="--provider:${o.provider.color}">
<p class="eyebrow">Option ${o.letter} · ${esc(o.roleTitle)}</p>
<h2>${n}. ${esc(o.title)}</h2>
<div class="badges">
  <span class="badge provider">${esc(o.provider.name)}</span>
  <span class="badge">${esc(o.pattern.name)}</span>
  <span class="badge">Fit ${o.scores.overall}/100</span>
  <span class="badge">Security: ${esc(o.security.rating)}</span>
  <span class="badge">Lock-in: ${esc(o.operations.lockIn)}</span>
</div>
<div class="callout"><strong>Why this option.</strong> ${esc(o.rationale)}</div>
<p>${esc(o.pattern.summary)}</p>

<h3>Architecture</h3>
<figure>${renderDiagramSvg(applyOverrides(buildDiagram(o, p.requirements), opts.diagrams?.[diagramKey(o)]), {
    legend: true,
    idPrefix: `fig-${o.letter.toLowerCase()}`,
    className: 'diagram',
  })}<figcaption>Figure ${o.letter}. Logical architecture for ${esc(o.title)}. Icon colours indicate service category; dashed outlines mark third-party services.</figcaption></figure>
<table class="grid compact"><thead><tr><th>Layer</th><th>Service</th><th>Role in the design</th></tr></thead><tbody>${o.components
    .map(
      (c) =>
        `<tr><td>${esc(c.layer)}</td><td>${esc(c.service)}${c.thirdParty ? ' <span class="tag">third-party</span>' : ''}</td><td>${esc(
          c.purpose,
        )}</td></tr>`,
    )
    .join('')}</tbody></table>

<h3>Estimated costs</h3>
<div class="kpis">
  <div class="kpi"><span>Monthly estimate</span><strong>${usd(o.cost.monthly)}</strong><em>${usdRange(o.cost.monthlyLow, o.cost.monthlyHigh)}</em></div>
  <div class="kpi"><span>Annual run-rate</span><strong>${usd(o.cost.annual)}</strong><em>on-demand pricing</em></div>
  <div class="kpi"><span>With 1-year commitment</span><strong>${usd(o.cost.committedMonthly)}</strong><em>${
    o.cost.commitmentSavingsMonthly > 0 ? `saves ${usd(o.cost.commitmentSavingsMonthly)}/month` : 'no reserved pricing'
  }</em></div>
  <div class="kpi"><span>Budget usage</span><strong class="${over ? 'bad' : 'good'}">${pct(o.budgetRatio)}</strong><em>${esc(budgetUsage(o))}</em></div>
</div>
<div class="budget-bar" aria-label="Budget usage"><div class="${over ? 'over' : ''}" style="width:${budgetPct.toFixed(1)}%"></div></div>
<table class="grid costs"><thead><tr><th>Category</th><th>Service & sizing</th><th class="num">Monthly</th></tr></thead>
<tbody>${lines}</tbody>
<tfoot><tr><td colspan="2">Total estimated monthly cost</td><td class="num">${usd(o.cost.monthly)}</td></tr></tfoot></table>
<p class="muted small">Commitment pricing: ${esc(o.cost.commitmentName)}. Support plan: ${esc(o.cost.supportPlan)}.</p>

<h3>Security & compliance</h3>
<p>Overall security posture: <strong>${esc(o.security.rating)}</strong> (${o.security.score}/100). ${esc(o.security.sharedResponsibility)}</p>
${compliance}
<div class="cols">
  <div><h4>Built-in controls</h4><ul class="check">${o.security.controls.map((c) => `<li>${esc(c)}</li>`).join('')}</ul></div>
  <div><h4>Security strengths</h4><ul class="plus">${o.security.strengths.map((c) => `<li>${esc(c)}</li>`).join('')}</ul></div>
</div>
<h4>Security trade-offs and mitigations</h4>
<table class="grid compact"><thead><tr><th>Trade-off / risk</th><th>Recommended mitigation</th></tr></thead><tbody>${tradeoffs}</tbody></table>

<h3>Operations & team fit</h3>
<table class="kv compact">
<tr><th scope="row">Operational burden</th><td>${esc(o.operations.opsBurden)}</td></tr>
<tr><th scope="row">Vendor lock-in</th><td>${esc(o.operations.lockIn)}</td></tr>
<tr><th scope="row">Team fit score</th><td>${o.scores.teamFit}/100</td></tr>
<tr><th scope="row">Skills to develop</th><td>${o.operations.skillGaps.length ? esc(o.operations.skillGaps.join('; ')) : 'None — the team has the core skills today'}</td></tr>
</table>
<div class="cols">
  <div><h4>Advantages</h4><ul class="plus">${o.pros.map((x) => `<li>${esc(x)}</li>`).join('') || '<li>—</li>'}</ul></div>
  <div><h4>Considerations</h4><ul class="minus">${o.cons.map((x) => `<li>${esc(x)}</li>`).join('') || '<li>No significant concerns identified.</li>'}</ul></div>
</div>

<h3>Implementation plan</h3>
<p>Estimated effort: <strong>${num(o.effort.personWeeks)} person-weeks</strong> (range ${num(o.effort.low)}–${num(
    o.effort.high,
  )}), approximately <strong>${o.effort.calendarWeeks} calendar weeks</strong>.</p>
${fees}
<table class="grid compact"><thead><tr><th>Phase</th><th>Key activities</th><th class="num">Effort</th></tr></thead><tbody>${o.effort.phases
    .map((ph) => `<tr><td>${esc(ph.name)}</td><td>${esc(ph.activities)}</td><td class="num">${num(ph.weeks)} wks</td></tr>`)
    .join('')}</tbody></table>
<p class="muted small">Effort drivers: ${esc(o.effort.drivers.join(' · '))}</p>
</section>`;
}

function comparison(p: Proposal): string {
  const head = p.options
    .map((o) => `<th style="--c:${o.provider.color}"><span class="pill" style="--c:${o.provider.color}">${o.letter}</span> ${esc(o.title)}</th>`)
    .join('');
  const row = (label: string, cells: string[], best?: number) =>
    `<tr><th scope="row">${esc(label)}</th>${cells.map((c, i) => `<td${i === best ? ' class="best"' : ''}>${c}</td>`).join('')}</tr>`;
  const argBest = (values: number[], higher: boolean) => {
    const target = higher ? Math.max(...values) : Math.min(...values);
    return values.indexOf(target);
  };
  const o = p.options;
  const rows = [
    row('Role', o.map((x) => esc(x.roleTitle))),
    row('Provider', o.map((x) => esc(x.provider.name))),
    row('Operating model', o.map((x) => esc(x.pattern.name))),
    row('Monthly estimate', o.map((x) => usd(x.cost.monthly)), argBest(o.map((x) => x.cost.monthly), false)),
    row('Planning range', o.map((x) => usdRange(x.cost.monthlyLow, x.cost.monthlyHigh))),
    row('With 1-year commitment', o.map((x) => usd(x.cost.committedMonthly)), argBest(o.map((x) => x.cost.committedMonthly), false)),
    row('Annual run-rate', o.map((x) => usd(x.cost.annual))),
    row('Budget usage', o.map((x) => pct(x.budgetRatio))),
    ...SCORE_DIMENSIONS.map((d) =>
      row(SCORE_LABELS[d], o.map((x) => scoreBar(x.scores[d])), argBest(o.map((x) => x.scores[d]), true)),
    ),
    row('Overall fit', o.map((x) => `<strong>${x.scores.overall}/100</strong>`), argBest(o.map((x) => x.scores.overall), true)),
    row('Security rating', o.map((x) => esc(x.security.rating))),
    row('Vendor lock-in', o.map((x) => esc(x.operations.lockIn))),
    row('Operational burden', o.map((x) => esc(x.operations.opsBurden))),
    row('Implementation effort', o.map((x) => `${num(x.effort.personWeeks)} person-weeks`), argBest(o.map((x) => x.effort.personWeeks), false)),
    ...(o.every((x) => x.effort.fees)
      ? [row('Professional services', o.map((x) => usd(x.effort.fees!.expected)), argBest(o.map((x) => x.effort.fees!.expected), false))]
      : []),
  ];
  return `<p>Highlighted cells mark the strongest option on each measure.</p>
<table class="grid matrix"><thead><tr><th></th>${head}</tr></thead><tbody>${rows.join('')}</tbody></table>`;
}

function scoreBar(v: number): string {
  return `<span class="score"><span class="bar"><span style="width:${v}%"></span></span>${v}</span>`;
}

function recommendation(p: Proposal): string {
  const a = p.options[0];
  const intro = a
    ? `<p>We recommend proceeding with <strong>Option A — ${esc(a.title)}</strong>. ${esc(a.rationale)} ${
        p.options.length > 1
          ? 'The alternatives remain valid should priorities change — for example, if cost pressure increases or the client prefers a different provider relationship.'
          : ''
      }</p>`
    : '<p>No option satisfied the stated constraints.</p>';
  return `${intro}<h3>Next steps</h3><ol class="steps">${nextSteps(p)
    .map((s) => `<li>${esc(s)}</li>`)
    .join('')}</ol>`;
}

function appendixA(p: Proposal): string {
  const rows = p.evaluated
    .map(
      (e) =>
        `<tr${e.selected ? ' class="hl"' : ''}><td>${esc(e.provider)}</td><td>${esc(e.pattern)}</td><td class="num">${usd(
          e.monthly,
        )}</td><td class="num">${e.overall}</td><td>${e.selected ? 'Proposed' : ''}</td></tr>`,
    )
    .join('');
  const rejected = p.rejected.length
    ? `<h3>Excluded by hard constraints</h3><table class="grid compact"><thead><tr><th>Candidate</th><th>Reason</th></tr></thead><tbody>${p.rejected
        .map((r) => `<tr><td>${esc(r.subject)}</td><td>${esc(r.reason)}</td></tr>`)
        .join('')}</tbody></table>`
    : '';
  return `<p>Every combination of provider and operating model that passed the hard constraints was costed and scored. Proposed options are highlighted; the remaining designs were set aside for scoring lower or duplicating a proposed option's trade-offs.</p>
<table class="grid compact"><thead><tr><th>Provider</th><th>Operating model</th><th class="num">Est. monthly</th><th class="num">Fit score</th><th></th></tr></thead><tbody>${rows}</tbody></table>
${rejected}`;
}

function appendixB(p: Proposal): string {
  const pr = p.requirements.preferences.priorities;
  return `<h3>Assumptions</h3><ul>${p.assumptions.map((a) => `<li>${esc(a)}</li>`).join('')}</ul>
<h3>Scoring methodology</h3>
<p>Each design is scored 0–100 on six dimensions. The overall fit is a weighted average using the client's priority weights — cost ${pr.cost}, security & compliance ${pr.security}, team fit ${pr.teamFit}, portability ${pr.portability}, speed to market ${pr.speed} — plus a fixed weight of 3 for scale fit. Designs relying on providers with limited coverage of a required compliance framework receive a penalty; preferred providers receive a small bonus. Providers lacking a required attestation or data-residency region are excluded outright.</p>
<p class="muted small">Generated by multicloud-architect ${esc(p.engineVersion)} · pricing data ${esc(p.pricingAsOf)} · ${esc(p.id)}</p>`;
}

function styles(accent: string): string {
  return `
:root{--accent:${accent};--ink:#1d2733;--muted:#64708a;--line:#e1e5ec;--soft:#f5f7fa;--good:#1a7f4b;--bad:#b42318}
*{box-sizing:border-box}
html{-webkit-print-color-adjust:exact;print-color-adjust:exact}
body{margin:0;background:#eef1f5;color:var(--ink);font:14px/1.55 "Inter","Segoe UI",system-ui,-apple-system,sans-serif}
.doc{max-width:900px;margin:24px auto;background:#fff;box-shadow:0 2px 24px rgba(20,30,50,.08)}
.section{padding:40px 56px;border-top:1px solid var(--line)}
h1{font-size:34px;line-height:1.15;margin:8px 0 12px;letter-spacing:-.01em}
h2{font-size:22px;margin:0 0 16px;color:var(--accent)}
h3{font-size:16px;margin:28px 0 10px;padding-bottom:4px;border-bottom:2px solid var(--line)}
h4{font-size:13px;margin:16px 0 6px;text-transform:uppercase;letter-spacing:.05em;color:var(--muted)}
p{margin:0 0 12px}
a{color:var(--accent)}
.muted{color:var(--muted)}.small{font-size:12px}
.eyebrow{text-transform:uppercase;letter-spacing:.12em;font-size:11px;font-weight:700;color:var(--muted);margin:0 0 4px}
.cover{position:relative;padding:120px 56px 56px;min-height:640px;display:flex;flex-direction:column}
.cover-band{position:absolute;inset:0 0 auto 0;height:14px;background:var(--accent)}
.cover .eyebrow{color:var(--accent)}
.cover-sub{font-size:18px;color:var(--muted)}
.cover-meta{display:grid;grid-template-columns:1fr 1fr;gap:18px 32px;margin:48px 0 auto;padding-top:24px;border-top:1px solid var(--line)}
.cover-meta dt{font-size:11px;text-transform:uppercase;letter-spacing:.08em;color:var(--muted)}
.cover-meta dd{margin:2px 0 0;font-weight:600}
.confidential{font-size:12px;color:var(--muted);margin-top:48px}
.toc ol{padding-left:20px;margin:0 0 12px}.toc li{padding:3px 0}
table{width:100%;border-collapse:collapse;margin:8px 0 16px;font-size:13px}
th,td{text-align:left;vertical-align:top;padding:8px 10px}
.grid th{background:var(--soft);font-weight:600;font-size:12px;border-bottom:1px solid var(--line)}
.grid td{border-bottom:1px solid var(--line)}
.grid.compact td,.grid.compact th{padding:6px 8px}
.grid tfoot td{font-weight:700;border-top:2px solid var(--ink);border-bottom:none}
.num{text-align:right;white-space:nowrap}
tr.hl td{background:color-mix(in srgb,var(--accent) 6%,#fff)}
.kv th{width:30%;color:var(--muted);font-weight:600;border-bottom:1px solid var(--line)}
.kv td{border-bottom:1px solid var(--line)}
.pill{display:inline-flex;align-items:center;justify-content:center;width:24px;height:24px;border-radius:50%;background:var(--c);color:#fff;font-weight:700;font-size:12px}
.badges{display:flex;flex-wrap:wrap;gap:6px;margin:4px 0 16px}
.badge{border:1px solid var(--line);border-radius:999px;padding:2px 10px;font-size:12px;background:var(--soft)}
.badge.provider{background:var(--provider);border-color:var(--provider);color:#fff;font-weight:600}
.option h2{color:var(--ink)}
.option .eyebrow{color:var(--provider)}
.tag{display:inline-block;font-size:10px;padding:0 6px;border-radius:4px;background:#fff4e5;color:#8a5300;border:1px solid #f5d6a8;vertical-align:1px}
.callout{background:color-mix(in srgb,var(--accent) 7%,#fff);border-left:4px solid var(--accent);padding:12px 16px;margin:12px 0 16px;border-radius:0 6px 6px 0}
.callout.warn{background:#fff8eb;border-color:#e3a008}
.callout ul{margin:6px 0 0;padding-left:18px}
figure{margin:8px 0 16px}figcaption{font-size:12px;color:var(--muted);text-align:center;margin-top:4px}
.diagram{width:100%;height:auto;display:block}
.kpis{display:grid;grid-template-columns:repeat(4,1fr);gap:10px;margin:8px 0 10px}
.kpi{border:1px solid var(--line);border-radius:8px;padding:10px 12px;display:flex;flex-direction:column}
.kpi span{font-size:11px;color:var(--muted);text-transform:uppercase;letter-spacing:.05em}
.kpi strong{font-size:20px;margin:2px 0}
.kpi em{font-style:normal;font-size:11px;color:var(--muted)}
.good{color:var(--good)}.bad{color:var(--bad)}
.budget-bar{height:8px;border-radius:4px;background:var(--soft);overflow:hidden;margin-bottom:12px;border:1px solid var(--line)}
.budget-bar div{height:100%;background:var(--good)}.budget-bar div.over{background:var(--bad)}
.status{font-size:12px;font-weight:600;padding:1px 8px;border-radius:999px}
.status.full{background:#e7f6ee;color:var(--good)}.status.limited{background:#fff4e5;color:#8a5300}.status.none{background:#fdecea;color:var(--bad)}
.cols{display:grid;grid-template-columns:1fr 1fr;gap:24px}
ul{padding-left:20px;margin:4px 0 12px}
ul.check,ul.plus,ul.minus{list-style:none;padding-left:0}
ul.check li,ul.plus li,ul.minus li{position:relative;padding-left:20px;margin-bottom:4px}
ul.check li::before{content:"✓";position:absolute;left:0;color:var(--good);font-weight:700}
ul.plus li::before{content:"+";position:absolute;left:2px;color:var(--good);font-weight:700}
ul.minus li::before{content:"–";position:absolute;left:2px;color:var(--bad);font-weight:700}
.matrix th[scope=row]{width:22%;color:var(--muted);font-weight:600;background:#fff}
.matrix td.best{background:#e7f6ee;font-weight:600}
.score{display:inline-flex;align-items:center;gap:6px}
.score .bar{display:inline-block;width:60px;height:6px;background:var(--soft);border-radius:3px;overflow:hidden;border:1px solid var(--line)}
.score .bar span{display:block;height:100%;background:var(--accent)}
.steps li{margin-bottom:6px}
.disclaimer{padding:24px 56px 40px;font-size:11px;color:var(--muted);border-top:1px solid var(--line)}
@media (max-width:720px){.section,.cover{padding-left:20px;padding-right:20px}.kpis{grid-template-columns:1fr 1fr}.cols{grid-template-columns:1fr}}
@page{size:A4;margin:16mm 14mm}
@media print{
  body{background:#fff;font-size:11.5px}
  .doc{max-width:none;margin:0;box-shadow:none}
  .section{padding:0 0 12px;border-top:none}
  .cover{padding:80px 0 0;min-height:auto;height:250mm;page-break-after:always}
  .cover-band{inset:0 0 auto 0}
  .toc{page-break-after:always}
  .option,#comparison,#next-steps,#appendix-a,#requirements{page-break-before:always}
  h3,h4{page-break-after:avoid}
  tr,figure,.kpis,.callout{page-break-inside:avoid}
  a{color:inherit;text-decoration:none}
  .disclaimer{padding:16px 0 0}
}`;
}
