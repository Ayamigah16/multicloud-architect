import { describe, expect, it } from 'vitest';
import { entitlementsFor } from '../../src/core/plans';
import { loadConfig } from '../../src/server/config';
import { RateLimiter, hashPassword, setPasswordCost, verifyPassword } from '../../src/server/security';
import { WebhookSignatureError, formEncode, signWebhook, subscriptionState, verifyWebhook } from '../../src/server/stripe';

describe('verifyWebhook', () => {
  const body = JSON.stringify({ id: 'evt_1', type: 'x', data: { object: {} } });
  const secret = 'whsec_abc';

  it('accepts a valid signature, including one among several', () => {
    const header = signWebhook(body, secret);
    expect(verifyWebhook(body, header, secret)).toMatchObject({ id: 'evt_1' });
    const [t, v1] = header.split(',');
    expect(verifyWebhook(body, `${t},v1=deadbeef,${v1}`, secret)).toBeTruthy();
  });

  it('rejects tampering, wrong secrets, stale timestamps and malformed headers', () => {
    const header = signWebhook(body, secret);
    expect(() => verifyWebhook(body.replace('evt_1', 'evt_2'), header, secret)).toThrow(WebhookSignatureError);
    expect(() => verifyWebhook(body, header, 'whsec_other')).toThrow(WebhookSignatureError);
    const old = signWebhook(body, secret, Math.floor(Date.now() / 1000) - 3600);
    expect(() => verifyWebhook(body, old, secret)).toThrow(/tolerance/);
    expect(() => verifyWebhook(body, 'garbage', secret)).toThrow(/malformed/);
    expect(() => verifyWebhook(body, undefined, secret)).toThrow(/missing/);
  });
});

describe('subscriptionState', () => {
  const prices = { pro: 'price_pro', team: 'price_team' };
  const sub = (status: string, price: string) => ({ status, items: { data: [{ price: { id: price }, current_period_end: 1_900_000_000 }] } });

  it('grants the plan for active, trialing and past_due subscriptions', () => {
    expect(subscriptionState(sub('active', 'price_team'), prices).plan).toBe('team');
    expect(subscriptionState(sub('trialing', 'price_pro'), prices).plan).toBe('pro');
    expect(subscriptionState(sub('past_due', 'price_pro'), prices).plan).toBe('pro');
    expect(subscriptionState(sub('active', 'price_pro'), prices).currentPeriodEnd?.getUTCFullYear()).toBe(2030);
  });

  it('falls back to free for terminal states and unknown prices', () => {
    expect(subscriptionState(sub('canceled', 'price_team'), prices).plan).toBe('free');
    expect(subscriptionState(sub('incomplete_expired', 'price_pro'), prices).plan).toBe('free');
    expect(subscriptionState(sub('active', 'price_unknown'), prices).plan).toBe('free');
  });
});

describe('formEncode', () => {
  it('encodes nested params the way Stripe expects', () => {
    expect(formEncode({ a: 'x y', line_items: { 0: { price: 'p', quantity: 1 } }, skip: undefined })).toEqual([
      'a=x%20y',
      'line_items%5B0%5D%5Bprice%5D=p',
      'line_items%5B0%5D%5Bquantity%5D=1',
    ]);
  });
});

describe('passwords', () => {
  it('hashes with a per-password salt and verifies', async () => {
    setPasswordCost(14);
    const a = await hashPassword('correct horse battery');
    const b = await hashPassword('correct horse battery');
    expect(a).not.toBe(b);
    expect(a.startsWith('scrypt$16384$8$1$')).toBe(true);
    expect(await verifyPassword('correct horse battery', a)).toBe(true);
    expect(await verifyPassword('Correct horse battery', a)).toBe(false);
    expect(await verifyPassword('anything', 'not-a-hash')).toBe(false);
  });
});

describe('RateLimiter', () => {
  it('allows up to the limit per window, then reports seconds to wait', () => {
    const rl = new RateLimiter(2, 60_000);
    expect(rl.check('k', 0)).toBe(0);
    expect(rl.check('k', 1)).toBe(0);
    expect(rl.check('k', 2)).toBe(60);
    expect(rl.check('other', 2)).toBe(0);
    expect(rl.check('k', 60_001)).toBe(0);
  });
});

describe('loadConfig', () => {
  it('defaults to a self-hosted setup with billing off', () => {
    const c = loadConfig({});
    expect(c.billingEnabled).toBe(false);
    expect(c.secureCookies).toBe(false);
    expect(entitlementsFor('free', c.billingEnabled).terraformExport).toBe(true);
  });

  it('requires https and a real mailer in production', () => {
    expect(() => loadConfig({ NODE_ENV: 'production', APP_URL: 'http://x.example' })).toThrow(/APP_URL: must be https/);
    expect(() => loadConfig({ NODE_ENV: 'production', APP_URL: 'https://x.example' })).toThrow(/MAIL_DRIVER/);
    const ok = loadConfig({ NODE_ENV: 'production', APP_URL: 'https://x.example', MAIL_DRIVER: 'resend', RESEND_API_KEY: 're_x' });
    expect(ok.secureCookies).toBe(true);
  });

  it('rejects partial Stripe configuration', () => {
    expect(() => loadConfig({ STRIPE_SECRET_KEY: 'sk_x' })).toThrow(/set all of STRIPE_/);
  });
});
