/**
 * Subscription plans and the features each unlocks. Shared by the server (enforcement) and the
 * web app (display and upgrade prompts). Prices shown here are display values only; Stripe price
 * IDs configured on the server are the source of truth for what is charged.
 */

export type PlanId = 'free' | 'pro' | 'team';

export interface Entitlements {
  /** Proposals that can be created per calendar month (null = unlimited). */
  proposalsPerMonth: number | null;
  /** Workspace members including the owner. */
  maxMembers: number;
  terraformExport: boolean;
  /** Consultant branding (logo colour, company) on shared proposals and exports. */
  customBranding: boolean;
  /** Public client links remove the "Made with Multicloud Architect" footer. */
  removeFooter: boolean;
}

export interface Plan {
  id: PlanId;
  name: string;
  priceMonthly: number;
  tagline: string;
  highlights: string[];
  entitlements: Entitlements;
}

export const PLANS: Record<PlanId, Plan> = {
  free: {
    id: 'free',
    name: 'Starter',
    priceMonthly: 0,
    tagline: 'Try it on your next pitch',
    highlights: ['3 proposals per month', 'All 5 clouds, diagrams and PDF export', 'Shareable client links'],
    entitlements: { proposalsPerMonth: 3, maxMembers: 1, terraformExport: false, customBranding: false, removeFooter: false },
  },
  pro: {
    id: 'pro',
    name: 'Pro',
    priceMonthly: 29,
    tagline: 'For independent consultants',
    highlights: ['Unlimited proposals', 'Terraform for every option', 'Your branding on every document', 'No footer on client links'],
    entitlements: { proposalsPerMonth: null, maxMembers: 1, terraformExport: true, customBranding: true, removeFooter: true },
  },
  team: {
    id: 'team',
    name: 'Team',
    priceMonthly: 79,
    tagline: 'For boutique consultancies',
    highlights: ['Everything in Pro', 'Up to 10 teammates', 'Shared proposal library', 'Roles and audit log'],
    entitlements: { proposalsPerMonth: null, maxMembers: 10, terraformExport: true, customBranding: true, removeFooter: true },
  },
};

/** Everything unlocked: used when billing is not configured (self-hosted deployments). */
export const UNLIMITED: Entitlements = {
  proposalsPerMonth: null,
  maxMembers: 1000,
  terraformExport: true,
  customBranding: true,
  removeFooter: true,
};

export function entitlementsFor(plan: PlanId, billingEnabled: boolean): Entitlements {
  return billingEnabled ? PLANS[plan].entitlements : UNLIMITED;
}
