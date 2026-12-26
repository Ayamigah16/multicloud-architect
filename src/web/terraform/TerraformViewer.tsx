import { useEffect, useMemo, useState } from 'react';
import { strToU8, zipSync } from 'fflate';
import type { Proposal } from '../../core/engine';
import { generateTerraform, type TerraformProject } from '../../iac/index';
import { download, fileSlug } from '../state';
import { highlight } from './highlight';
import './terraform.css';

interface Props {
  proposal: Proposal;
  initialLetter?: string;
  onClose: () => void;
}

const FILE_HINTS: Record<string, string> = {
  'README.md': 'How to use this project',
  'versions.tf': 'Terraform and provider versions',
  'providers.tf': 'Provider configuration',
  'variables.tf': 'Inputs and sizing defaults',
  'main.tf': 'Naming, tags, shared data',
  'network.tf': 'Network and connectivity',
  'compute.tf': 'Application tier and ingress',
  'data.tf': 'Databases, cache, storage, queues',
  'edge.tf': 'CDN and WAF',
  'security.tf': 'Keys, secrets, threat detection',
  'observability.tf': 'Logs, alerts, notifications',
  'dr.tf': 'Disaster recovery',
  'outputs.tf': 'Endpoints and identifiers',
  'terraform.tfvars.example': 'Values to fill in',
};

function zipProjects(projects: TerraformProject[], root?: string): Uint8Array {
  const entries: Record<string, Uint8Array> = {};
  for (const p of projects) {
    for (const f of p.files) entries[[root, p.name, f.path].filter(Boolean).join('/')] = strToU8(f.content);
  }
  return zipSync(entries, { level: 6 });
}

function downloadBytes(filename: string, bytes: Uint8Array): void {
  const url = URL.createObjectURL(new Blob([bytes as BlobPart], { type: 'application/zip' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function TerraformViewer({ proposal, initialLetter, onClose }: Props) {
  const projects = useMemo(() => proposal.options.map((o) => generateTerraform(o, proposal.requirements)), [proposal]);
  const [index, setIndex] = useState(() => Math.max(0, proposal.options.findIndex((o) => o.letter === initialLetter)));
  const project = projects[Math.min(index, projects.length - 1)]!;
  const [path, setPath] = useState('README.md');
  const [copied, setCopied] = useState(false);
  const file = project.files.find((f) => f.path === path) ?? project.files[0]!;
  const lines = useMemo(() => highlight(file.path, file.content), [file]);
  const base = fileSlug(`${proposal.requirements.project.client}-${proposal.requirements.project.name}`);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(file.content);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      // Clipboard can be unavailable (permissions, insecure context); the download still works.
    }
  };

  const tfFiles = project.files.filter((f) => f.path.endsWith('.tf')).length;
  const lineCount = project.files.reduce((n, f) => n + f.content.split('\n').length - 1, 0);

  return (
    <div className="tf-viewer" role="dialog" aria-modal="true" aria-label="Terraform code">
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
              onClick={() => {
                setIndex(i);
                if (!projects[i]!.files.some((f) => f.path === path)) setPath('README.md');
              }}
            >
              <span className="mc-tab-letter">{o.letter}</span>
              <span className="mc-tab-text">
                {o.title}
                <small>{projects[i]!.resourceCount} resources · Terraform</small>
              </span>
            </button>
          ))}
        </div>
        <div className="btn-row">
          <button type="button" className="btn primary" onClick={() => downloadBytes(`${base}-${project.name}.zip`, zipProjects([project]))}>
            Download .zip
          </button>
          {projects.length > 1 && (
            <button type="button" className="btn" onClick={() => downloadBytes(`${base}-terraform.zip`, zipProjects(projects, `${base}-terraform`))}>
              All options (.zip)
            </button>
          )}
          <button type="button" className="btn ghost" onClick={onClose} aria-label="Close Terraform viewer">
            Close
          </button>
        </div>
      </header>
      <div className="tf-body">
        <nav className="tf-files" aria-label="Project files">
          <p className="tf-project">
            <strong>{project.name}/</strong>
            <span>
              {project.resourceCount} resources · {tfFiles} .tf files · {lineCount.toLocaleString('en-US')} lines
            </span>
          </p>
          <ul>
            {project.files.map((f) => (
              <li key={f.path}>
                <button type="button" className={f.path === file.path ? 'active' : ''} onClick={() => setPath(f.path)} aria-current={f.path === file.path}>
                  <span className={`tf-ext ext-${f.path.split('.').pop()}`} aria-hidden />
                  <span className="tf-name">
                    {f.path}
                    {FILE_HINTS[f.path] && <small>{FILE_HINTS[f.path]}</small>}
                  </span>
                </button>
              </li>
            ))}
          </ul>
          <p className="tf-note">
            Generated from this proposal's sizing and controls. Review, then run <code>terraform init</code> and <code>terraform plan</code>{' '}
            before applying.
          </p>
        </nav>
        <section className="tf-code" aria-label={file.path}>
          <div className="tf-code-bar">
            <span>{file.path}</span>
            <div className="btn-row">
              <button type="button" className="btn" onClick={() => void copy()}>
                {copied ? 'Copied ✓' : 'Copy'}
              </button>
              <button type="button" className="btn" onClick={() => download(file.path.split('/').pop()!, file.content, 'text/plain')}>
                Download file
              </button>
            </div>
          </div>
          <pre className="tf-pre">
            <code>
              {lines.map((html, i) => (
                // Highlighted HTML is produced by our highlighter, which escapes all input text.
                <span key={i} className="tf-line" data-n={i + 1} dangerouslySetInnerHTML={{ __html: html || ' ' }} />
              ))}
            </code>
          </pre>
        </section>
      </div>
    </div>
  );
}
