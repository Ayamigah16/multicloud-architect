/** Typed fetch wrapper for the app's JSON API (same-origin, cookie session). */
import type { Entitlements, Plan, PlanId } from '../../core/plans';
import type { RequirementsInput } from '../../core/requirements';
import type { DiagramOverrides } from '../../diagram/model';

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly details?: unknown,
  ) {
    super(message);
  }
}

export async function api<T = unknown>(method: string, path: string, body?: unknown): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`/api${path}`, {
      method,
      credentials: 'same-origin',
      headers: body === undefined ? undefined : { 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch {
    throw new ApiError(0, 'network', 'Cannot reach the server. Check your connection and try again.');
  }
  const text = await res.text();
  let data: unknown = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    // Non-JSON (e.g. a proxy error page).
  }
  if (!res.ok) {
    const err = (data as { error?: { code?: string; message?: string; details?: unknown } } | null)?.error;
    throw new ApiError(res.status, err?.code ?? 'http_error', err?.message ?? `Request failed (${res.status}).`, err?.details);
  }
  return data as T;
}

export const get = <T>(path: string) => api<T>('GET', path);
export const post = <T>(path: string, body: unknown = {}) => api<T>('POST', path, body);
export const put = <T>(path: string, body: unknown) => api<T>('PUT', path, body);
export const patch = <T>(path: string, body: unknown) => api<T>('PATCH', path, body);
export const del = <T>(path: string, body?: unknown) => api<T>('DELETE', path, body);

// ---- API shapes ------------------------------------------------------------------------------

export type Role = 'owner' | 'admin' | 'member';
export type ProposalStatus = 'draft' | 'sent' | 'won' | 'lost' | 'archived';

export interface Me {
  user: { id: string; email: string; name: string } | null;
  billingEnabled: boolean;
  workspace?: {
    id: string;
    name: string;
    plan: PlanId;
    role: Role;
    subscription_status: string | null;
    branding: { accentColor?: string; company?: string; consultantName?: string; email?: string; dailyRateUsd?: number };
  };
  workspaces?: { id: string; name: string; role: Role }[];
  entitlements?: Entitlements;
  usage?: { proposalsThisMonth: number };
}

export interface ProposalSummary {
  valid: boolean;
  budget?: number;
  options?: { letter: string; title: string; role: string; provider: string; color: string; monthly: number }[];
}

export interface ProposalListItem {
  id: string;
  title: string;
  client: string;
  status: ProposalStatus;
  summary: ProposalSummary;
  version: number;
  views: number;
  created_at: string;
  updated_at: string;
  created_by_name: string | null;
}

export interface ProposalDetail extends Omit<ProposalListItem, 'views'> {
  requirements: RequirementsInput;
  diagrams: Record<string, DiagramOverrides>;
}

export interface ShareLink {
  id: string;
  url: string;
  view_count: number;
  last_viewed_at: string | null;
  created_at: string;
}

export interface BillingInfo {
  enabled: boolean;
  plan: PlanId;
  subscription_status: string | null;
  current_period_end: string | null;
  has_customer: boolean;
  plans: Plan[];
}
