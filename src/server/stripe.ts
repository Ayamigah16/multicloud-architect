/**
 * Thin Stripe client over the REST API (no SDK): Checkout for upgrades, the Customer Portal for
 * self-service plan changes and cancellation, and webhook signature verification.
 */
import { createHmac } from 'node:crypto';
import type { PlanId } from '../core/plans';
import { safeEqual } from './security';

export interface StripeClient {
  createCheckoutSession(input: {
    priceId: string;
    workspaceId: string;
    customerId?: string | null;
    email: string;
    successUrl: string;
    cancelUrl: string;
  }): Promise<{ url: string }>;
  createPortalSession(input: { customerId: string; returnUrl: string }): Promise<{ url: string }>;
}

/** Encodes nested params the way Stripe expects: a[b][0][c]=v. */
export function formEncode(params: Record<string, unknown>, prefix = ''): string[] {
  const out: string[] = [];
  for (const [k, v] of Object.entries(params)) {
    if (v === undefined || v === null) continue;
    const key = prefix ? `${prefix}[${k}]` : k;
    if (typeof v === 'object') out.push(...formEncode(v as Record<string, unknown>, key));
    else out.push(`${encodeURIComponent(key)}=${encodeURIComponent(String(v))}`);
  }
  return out;
}

export function createStripeClient(secretKey: string, fetchImpl: typeof fetch = fetch): StripeClient {
  const post = async (path: string, params: Record<string, unknown>) => {
    const res = await fetchImpl(`https://api.stripe.com/v1/${path}`, {
      method: 'POST',
      headers: { authorization: `Bearer ${secretKey}`, 'content-type': 'application/x-www-form-urlencoded' },
      body: formEncode(params).join('&'),
      signal: AbortSignal.timeout(15_000),
    });
    const body = (await res.json()) as { url?: string; error?: { message?: string } };
    if (!res.ok || !body.url) throw new Error(`Stripe ${path} failed: ${body.error?.message ?? res.status}`);
    return { url: body.url };
  };
  return {
    createCheckoutSession: (i) =>
      post('checkout/sessions', {
        mode: 'subscription',
        line_items: { 0: { price: i.priceId, quantity: 1 } },
        client_reference_id: i.workspaceId,
        ...(i.customerId ? { customer: i.customerId } : { customer_email: i.email }),
        subscription_data: { metadata: { workspace_id: i.workspaceId } },
        allow_promotion_codes: 'true',
        success_url: i.successUrl,
        cancel_url: i.cancelUrl,
      }),
    createPortalSession: (i) => post('billing_portal/sessions', { customer: i.customerId, return_url: i.returnUrl }),
  };
}

export class WebhookSignatureError extends Error {}

/**
 * Verifies a `Stripe-Signature` header (t=timestamp,v1=hex-hmac,...) against the raw body.
 * Rejects stale timestamps to limit replay.
 */
export function verifyWebhook(rawBody: string, header: string | undefined, secret: string, toleranceSec = 300, now = Date.now()): unknown {
  if (!header) throw new WebhookSignatureError('missing signature header');
  const parts = header.split(',').map((p) => p.trim().split('=') as [string, string]);
  const t = parts.find(([k]) => k === 't')?.[1];
  const signatures = parts.filter(([k]) => k === 'v1').map(([, v]) => v);
  if (!t || !/^\d+$/.test(t) || signatures.length === 0) throw new WebhookSignatureError('malformed signature header');
  if (Math.abs(now / 1000 - Number(t)) > toleranceSec) throw new WebhookSignatureError('timestamp outside tolerance');
  const expected = createHmac('sha256', secret).update(`${t}.${rawBody}`).digest('hex');
  if (!signatures.some((s) => safeEqual(s, expected))) throw new WebhookSignatureError('signature mismatch');
  return JSON.parse(rawBody);
}

/** Builds a valid signature header — used by tests and local webhook replay tooling. */
export function signWebhook(rawBody: string, secret: string, t = Math.floor(Date.now() / 1000)): string {
  return `t=${t},v1=${createHmac('sha256', secret).update(`${t}.${rawBody}`).digest('hex')}`;
}

export interface SubscriptionState {
  plan: PlanId;
  status: string;
  currentPeriodEnd: Date | null;
}

/** Maps a Stripe subscription object to the plan it grants. */
export function subscriptionState(
  sub: { status?: string; items?: { data?: { price?: { id?: string }; current_period_end?: number }[] }; current_period_end?: number },
  prices: { pro: string; team: string },
): SubscriptionState {
  const status = sub.status ?? 'incomplete';
  const item = sub.items?.data?.[0];
  const priceId = item?.price?.id;
  const paidPlan: PlanId | null = priceId === prices.team ? 'team' : priceId === prices.pro ? 'pro' : null;
  // past_due keeps access while Stripe retries the payment; anything terminal falls back to free.
  const active = ['active', 'trialing', 'past_due'].includes(status);
  const periodEnd = item?.current_period_end ?? sub.current_period_end;
  return {
    plan: active && paidPlan ? paidPlan : 'free',
    status,
    currentPeriodEnd: periodEnd ? new Date(periodEnd * 1000) : null,
  };
}
