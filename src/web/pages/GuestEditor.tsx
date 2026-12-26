import { useCallback, useEffect, useState } from 'react';
import { UNLIMITED } from '../../core/plans';
import type { RequirementsInput } from '../../core/requirements';
import type { DiagramOverrides } from '../../diagram/model';
import { loadOverrides, saveOverrides, type OverridesMap } from '../canvas/storage';
import { Editor } from '../components/Editor';
import { Link, useTitle } from '../lib/router';
import { useSession } from '../lib/session';
import { loadDraft, saveDraft } from '../state';

/**
 * Try-before-signup: the full editor, with everything kept in this browser's local storage.
 * Also the fallback when the static site is deployed without the API server.
 */
export function GuestEditorPage() {
  useTitle('Try it');
  const { me, offline } = useSession();
  const [draft, setDraft] = useState<RequirementsInput>(loadDraft);
  const [diagrams, setDiagrams] = useState<OverridesMap>(loadOverrides);
  useEffect(() => saveDraft(draft), [draft]);
  useEffect(() => saveOverrides(diagrams), [diagrams]);
  const onDiagramChange = useCallback((key: string, next: DiagramOverrides) => setDiagrams((m) => ({ ...m, [key]: next })), []);

  return (
    <>
      <header className="app-nav">
        <div className="app-nav-start">
          <Link to="/" className="brand-link">
            <span className="logo" aria-hidden>
              ◆
            </span>
            <span className="brand-name">Multicloud Architect</span>
          </Link>
        </div>
        {!offline && (
          <div className="app-nav-end">
            {me?.user ? (
              <Link to="/app" className="btn primary">
                Go to your proposals
              </Link>
            ) : (
              <>
                <Link to="/login" className="btn ghost">
                  Sign in
                </Link>
                <Link to="/signup" className="btn primary">
                  Save your work — sign up free
                </Link>
              </>
            )}
          </div>
        )}
      </header>
      {!offline && !me?.user && (
        <div className="banner info">
          <span>You're trying Multicloud Architect without an account. Your inputs stay in this browser only.</span>
          <Link to="/signup">Create an account</Link>
          <span className="muted">to save proposals, share live links with clients and work with your team.</span>
        </div>
      )}
      <Editor draft={draft} onDraftChange={setDraft} diagrams={diagrams} onDiagramChange={onDiagramChange} entitlements={UNLIMITED} />
    </>
  );
}
