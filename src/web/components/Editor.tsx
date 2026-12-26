import { lazy, Suspense, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { generateProposal, type Proposal } from '../../core/engine';
import type { Entitlements } from '../../core/plans';
import { DEFAULT_REQUIREMENTS, parseRequirements, type RequirementsInput } from '../../core/requirements';
import type { DiagramOverrides } from '../../diagram/model';
import { renderHtml, renderJson, renderMarkdown } from '../../document/index';
import { Confirm, MenuButton, Spinner, useToast } from '../lib/ui';
import { EXAMPLES, download, fileSlug, fromJson, printHtml, setIn } from '../state';
import { RequirementsForm } from './RequirementsForm';
import { Results } from './Results';

// Heavy, rarely-opened tools load on demand.
const DiagramWorkspace = lazy(() => import('../canvas/DiagramWorkspace').then((m) => ({ default: m.DiagramWorkspace })));
const TerraformViewer = lazy(() => import('../terraform/TerraformViewer').then((m) => ({ default: m.TerraformViewer })));

type Outcome = { ok: true; proposal: Proposal } | { ok: false; errors: Record<string, string>; message?: string };

export interface EditorProps {
  draft: RequirementsInput;
  onDraftChange: (next: RequirementsInput | ((prev: RequirementsInput) => RequirementsInput)) => void;
  diagrams: Record<string, DiagramOverrides>;
  onDiagramChange: (key: string, next: DiagramOverrides) => void;
  entitlements: Entitlements;
  /** Called when a gated feature is used on a plan that does not include it. */
  onUpgrade?: (reason: string) => void;
  /** Extra controls shown at the start of the editor toolbar (title, save state, share…). */
  toolbarStart?: ReactNode;
  toolbarEnd?: ReactNode;
}

export function Editor({ draft, onDraftChange, diagrams, onDiagramChange, entitlements, onUpgrade, toolbarStart, toolbarEnd }: EditorProps) {
  const toast = useToast();
  const [preview, setPreview] = useState<string | null>(null);
  const [canvasLetter, setCanvasLetter] = useState<string | null>(null);
  const [terraformLetter, setTerraformLetter] = useState<string | null>(null);
  const [confirmReset, setConfirmReset] = useState(false);
  /** Inputs waiting to replace the current ones (example or import), pending confirmation. */
  const [replaceWith, setReplaceWith] = useState<{ label: string; data: RequirementsInput } | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!preview) return;
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setPreview(null);
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [preview]);

  const outcome: Outcome = useMemo(() => {
    const parsed = parseRequirements(draft);
    if (!parsed.ok) return { ok: false, errors: Object.fromEntries(parsed.errors.map((e) => [e.path, e.message])) };
    try {
      return { ok: true, proposal: generateProposal(parsed.value) };
    } catch (err) {
      return { ok: false, errors: {}, message: (err as Error).message };
    }
  }, [draft]);

  const update = (path: string[], value: unknown) => onDraftChange((d) => setIn(d, path, value));
  const baseName = fileSlug(`${draft.project.client}-${draft.project.name}`);

  const handleDownload = (format: 'html' | 'md' | 'json') => {
    if (!outcome.ok) return;
    const p = outcome.proposal;
    if (format === 'html') download(`${baseName}.html`, renderHtml(p, { diagrams }), 'text/html');
    if (format === 'md') download(`${baseName}.md`, renderMarkdown(p), 'text/markdown');
    if (format === 'json') download(`${baseName}.json`, renderJson(p), 'application/json');
  };

  const importFile = async (file: File) => {
    try {
      const data: unknown = JSON.parse(await file.text());
      // Accept either a bare requirements file or a full proposal JSON export.
      const req = data && typeof data === 'object' && 'requirements' in data ? (data as { requirements: unknown }).requirements : data;
      setReplaceWith({ label: file.name, data: fromJson(req) });
    } catch {
      toast(`Could not read ${file.name} — is it valid JSON?`, 'error');
    }
  };

  const openTerraform = (letter: string) => {
    if (!entitlements.terraformExport) onUpgrade?.('Terraform export is included in the Pro and Team plans.');
    else setTerraformLetter(letter);
  };

  return (
    <div className="editor">
      <div className="editor-toolbar">
        <div className="editor-toolbar-start">{toolbarStart}</div>
        <div className="btn-row">
          {toolbarEnd}
          <MenuButton label="More ▾">
            {(close) => (
              <>
                <div className="menu-label">Start from an example</div>
                {EXAMPLES.map((ex) => (
                  <button
                    key={ex.id}
                    type="button"
                    role="menuitem"
                    className="menu-item"
                    onClick={() => {
                      close();
                      setReplaceWith({ label: ex.label, data: ex.data });
                    }}
                  >
                    {ex.label}
                  </button>
                ))}
                <div className="menu-sep" />
                <button type="button" role="menuitem" className="menu-item" onClick={() => { close(); fileInput.current?.click(); }}>
                  Import inputs (JSON)…
                </button>
                <button
                  type="button"
                  role="menuitem"
                  className="menu-item"
                  onClick={() => {
                    close();
                    download(`${baseName}-requirements.json`, `${JSON.stringify(draft, null, 2)}\n`, 'application/json');
                  }}
                >
                  Export inputs (JSON)
                </button>
                <div className="menu-sep" />
                <button type="button" role="menuitem" className="menu-item" onClick={() => { close(); setConfirmReset(true); }}>
                  Reset to defaults…
                </button>
              </>
            )}
          </MenuButton>
          <input
            ref={fileInput}
            type="file"
            accept="application/json,.json"
            hidden
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) void importFile(f);
              e.target.value = '';
            }}
          />
        </div>
      </div>

      <main className="layout" id="main">
        <RequirementsForm draft={draft} update={update} errors={outcome.ok ? {} : outcome.errors} />
        <aside className="side" aria-label="Generated options">
          {outcome.ok ? (
            <Results
              proposal={outcome.proposal}
              onPreview={() => setPreview(renderHtml(outcome.proposal, { diagrams }))}
              onPrint={() => printHtml(renderHtml(outcome.proposal, { diagrams }))}
              onDownload={handleDownload}
              onOpenCanvas={setCanvasLetter}
              onOpenTerraform={openTerraform}
              terraformLocked={!entitlements.terraformExport}
              diagrams={diagrams}
            />
          ) : (
            <div className="card warn">
              <strong>Fix the highlighted fields to generate options</strong>
              <ul>
                {outcome.message && <li>{outcome.message}</li>}
                {Object.entries(outcome.errors).map(([path, msg]) => (
                  <li key={path}>
                    <code>{path}</code>: {msg}
                  </li>
                ))}
              </ul>
            </div>
          )}
        </aside>
      </main>

      {confirmReset && (
        <Confirm
          title="Reset all inputs?"
          message="Every field goes back to its default value. Diagram edits are kept."
          confirmLabel="Reset inputs"
          danger
          onCancel={() => setConfirmReset(false)}
          onConfirm={() => {
            onDraftChange(structuredClone(DEFAULT_REQUIREMENTS));
            setConfirmReset(false);
          }}
        />
      )}

      {replaceWith && (
        <Confirm
          title="Replace the current inputs?"
          message={
            <>
              Every field is replaced with <strong>{replaceWith.label}</strong>. Diagram edits are kept.
            </>
          }
          confirmLabel="Replace inputs"
          onCancel={() => setReplaceWith(null)}
          onConfirm={() => {
            onDraftChange(structuredClone(replaceWith.data));
            toast(`Loaded ${replaceWith.label}`);
            setReplaceWith(null);
          }}
        />
      )}

      {terraformLetter && outcome.ok && outcome.proposal.options.length > 0 && (
        <Suspense fallback={<Spinner label="Loading Terraform" />}>
          <TerraformViewer proposal={outcome.proposal} initialLetter={terraformLetter} onClose={() => setTerraformLetter(null)} />
        </Suspense>
      )}

      {canvasLetter && outcome.ok && outcome.proposal.options.length > 0 && (
        <Suspense fallback={<Spinner label="Loading canvas" />}>
          <DiagramWorkspace
            proposal={outcome.proposal}
            overrides={diagrams}
            onChange={onDiagramChange}
            initialLetter={canvasLetter}
            onClose={() => setCanvasLetter(null)}
          />
        </Suspense>
      )}

      {preview && (
        <div className="modal" role="dialog" aria-modal="true" aria-label="Proposal preview" onClick={() => setPreview(null)}>
          <div className="modal-inner" onClick={(e) => e.stopPropagation()}>
            <div className="modal-bar">
              <strong>Proposal preview</strong>
              <div className="btn-row">
                <button type="button" className="btn primary" onClick={() => printHtml(preview)}>
                  Save as PDF
                </button>
                <button type="button" className="btn" onClick={() => handleDownload('html')}>
                  Download HTML
                </button>
                <button type="button" className="btn ghost" onClick={() => setPreview(null)} aria-label="Close preview">
                  Close
                </button>
              </div>
            </div>
            {/* sandbox without scripts: the document is static and all user text is escaped */}
            <iframe title="Proposal preview" srcDoc={preview} sandbox="allow-same-origin allow-modals" />
          </div>
        </div>
      )}
    </div>
  );
}
