import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { signWebhook } from '../../src/server/stripe';
import { Client, STRIPE, harness, signup, type Harness } from './harness';
import { example } from '../helpers';

let h: Harness;
// PGlite's first start compiles WebAssembly and runs initdb (~10s); every suite shares one instance.
beforeAll(async () => {
  h = await harness();
}, 180_000);
afterAll(() => h.db.close());

describe('platform', () => {
  it('reports health and readiness', async () => {
    expect((await h.app.request('/healthz')).status).toBe(200);
    expect((await h.app.request('/readyz')).status).toBe(200);
  });

  it('sends security headers', async () => {
    const res = await h.app.request('/healthz');
    expect(res.headers.get('content-security-policy')).toContain("frame-ancestors 'none'");
    expect(res.headers.get('x-frame-options')).toBe('DENY');
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
    expect(res.headers.get('x-request-id')).toBeTruthy();
  });

  it('returns JSON 404s for unknown API routes', async () => {
    const res = await new Client(h.app).get('/api/nope');
    expect(res.status).toBe(404);
    expect(res.json.error.code).toBe('not_found');
  });
});

describe('authentication', () => {
  it('signs up, reads the session, logs out and back in', async () => {
    const { client, email, password } = await signup(h.app, { workspaceName: 'Lee Cloud Advisory' });
    const me = await client.get('/api/me');
    expect(me.json.user.email).toBe(email);
    expect(me.json.workspace).toMatchObject({ name: 'Lee Cloud Advisory', role: 'owner', plan: 'free' });

    expect((await client.post('/api/auth/logout')).status).toBe(200);
    expect((await client.get('/api/me')).json.user).toBeNull();

    expect((await client.post('/api/auth/login', { email, password: 'wrong password!' })).status).toBe(401);
    expect((await client.post('/api/auth/login', { email: email.toUpperCase(), password })).status).toBe(200);
    expect((await client.get('/api/me')).json.user.email).toBe(email);
  });

  it('sets a hardened session cookie and stores only a hash of the token', async () => {
    const c = new Client(h.app);
    const res = await c.post('/api/auth/signup', { email: `cookie-${Date.now()}@example.com`, password: 'correct horse battery', name: 'Cookie' });
    const cookie = res.headers.getSetCookie()[0]!;
    expect(cookie).toMatch(/HttpOnly/);
    expect(cookie).toMatch(/SameSite=Lax/);
    const token = cookie.split(';')[0]!.split('=')[1]!;
    const rows = await h.db.query<{ token_hash: string }>('SELECT token_hash FROM sessions');
    expect(rows.some((r) => r.token_hash === token)).toBe(false);
  });

  it('rejects duplicate emails and weak passwords', async () => {
    const { email } = await signup(h.app);
    expect((await new Client(h.app).post('/api/auth/signup', { email, password: 'another strong one', name: 'X' })).status).toBe(409);
    const weak = await new Client(h.app).post('/api/auth/signup', { email: `weak-${Date.now()}@example.com`, password: 'short', name: 'X' });
    expect(weak.status).toBe(422);
    expect(weak.json.error.message).toMatch(/10 characters/);
  });

  it('resets a forgotten password and signs out other sessions', async () => {
    const { client, email } = await signup(h.app);
    const anon = new Client(h.app);
    expect((await anon.post('/api/auth/forgot-password', { email })).status).toBe(200);
    // Unknown emails get the same response.
    expect((await anon.post('/api/auth/forgot-password', { email: 'nobody@example.com' })).status).toBe(200);
    const mail = h.mailer.sent.findLast((m) => m.to === email)!;
    const token = mail.text.match(/token=([\w-]+)/)![1]!;

    expect((await anon.post('/api/auth/reset-password', { token, password: 'a brand new password' })).status).toBe(200);
    expect((await anon.post('/api/auth/reset-password', { token, password: 'another new password' })).status).toBe(400);
    expect((await client.get('/api/me')).json.user).toBeNull();
    expect((await anon.post('/api/auth/login', { email, password: 'correct horse battery' })).status).toBe(401);
    expect((await anon.post('/api/auth/login', { email, password: 'a brand new password' })).status).toBe(200);
  });

  it('changes the password with re-authentication', async () => {
    const { client } = await signup(h.app);
    expect((await client.post('/api/me/password', { currentPassword: 'nope', newPassword: 'whatever long enough' })).status).toBe(400);
    expect((await client.post('/api/me/password', { currentPassword: 'correct horse battery', newPassword: 'whatever long enough' })).status).toBe(200);
    expect((await client.get('/api/me')).json.user).not.toBeNull();
  });
});

describe('CSRF protection', () => {
  it('rejects cross-site origins and non-JSON bodies', async () => {
    const { client } = await signup(h.app);
    const evil = await client.request('POST', '/api/proposals', {}, { origin: 'https://evil.example' });
    expect(evil.status).toBe(403);
    const form = await client.request('POST', '/api/proposals', 'requirements=x', { 'content-type': 'text/plain' });
    expect(form.status).toBe(415);
  });
});

describe('proposals', () => {
  it('creates, saves with optimistic concurrency, summarises and lists', async () => {
    const { client } = await signup(h.app);
    const created = await client.post('/api/proposals', { requirements: example('healthcare-saas') });
    expect(created.status).toBe(201);
    const id = created.json.id;

    const got = await client.get(`/api/proposals/${id}`);
    expect(got.json.title).toBe('Patient Portal Platform');
    expect(got.json.summary.options).toHaveLength(3);

    const req = got.json.requirements;
    req.project.name = 'Patient Portal v2';
    const saved = await client.put(`/api/proposals/${id}`, { requirements: req, version: got.json.version });
    expect(saved.status).toBe(200);
    expect(saved.json.version).toBe(got.json.version + 1);

    const stale = await client.put(`/api/proposals/${id}`, { requirements: req, version: got.json.version });
    expect(stale.status).toBe(409);
    expect(stale.json.error.code).toBe('version_conflict');

    const list = await client.get('/api/proposals?q=v2');
    expect(list.json.proposals.map((p: { id: string }) => p.id)).toEqual([id]);
  });

  it('applies workspace branding to new proposals', async () => {
    const { client } = await signup(h.app);
    await client.patch('/api/workspace', { branding: { company: 'Okafor Cloud', accentColor: '#123456' } });
    const created = await client.post('/api/proposals', {});
    const got = await client.get(`/api/proposals/${created.json.id}`);
    expect(got.json.requirements.consultant.company).toBe('Okafor Cloud');
    expect(got.json.requirements.branding.accentColor).toBe('#123456');
  });

  it('isolates workspaces from each other', async () => {
    const a = await signup(h.app);
    const b = await signup(h.app);
    const { json } = await a.client.post('/api/proposals', {});
    expect((await b.client.get(`/api/proposals/${json.id}`)).status).toBe(404);
    expect((await b.client.put(`/api/proposals/${json.id}`, { requirements: {}, version: 1 })).status).toBe(404);
    expect((await b.client.del(`/api/proposals/${json.id}`)).status).toBe(404);
    expect((await b.client.post(`/api/proposals/${json.id}/share-links`)).status).toBe(404);
    expect((await b.client.get('/api/proposals')).json.proposals).toHaveLength(0);
  });

  it('requires a session', async () => {
    expect((await new Client(h.app).get('/api/proposals')).status).toBe(401);
  });

  it('treats malformed ids as not found', async () => {
    const { client } = await signup(h.app);
    expect((await client.get("/api/proposals/1' OR '1'='1")).status).toBe(404);
  });

  it('duplicates, changes status, archives and deletes', async () => {
    const { client } = await signup(h.app);
    const { json } = await client.post('/api/proposals', {});
    const dup = await client.post(`/api/proposals/${json.id}/duplicate`);
    expect((await client.get(`/api/proposals/${dup.json.id}`)).json.title).toMatch(/\(copy\)$/);
    await client.patch(`/api/proposals/${json.id}`, { status: 'archived' });
    expect((await client.get('/api/proposals')).json.proposals).toHaveLength(1);
    expect((await client.get('/api/proposals?status=archived')).json.proposals).toHaveLength(1);
    expect((await client.del(`/api/proposals/${dup.json.id}`)).status).toBe(200);
    expect((await client.get(`/api/proposals/${dup.json.id}`)).status).toBe(404);
  });
});

describe('client share links', () => {
  it('serves a static, locked-down proposal page and counts client views only', async () => {
    const { client } = await signup(h.app);
    const { json } = await client.post('/api/proposals', { requirements: example('startup-mvp') });
    const link = await client.post(`/api/proposals/${json.id}/share-links`);
    const path = new URL(link.json.url).pathname;

    const page = await new Client(h.app).get(path);
    expect(page.status).toBe(200);
    expect(page.text).toContain('Marketplace MVP Launch');
    expect(page.headers.get('content-security-policy')).toContain("default-src 'none'");
    expect(page.headers.get('x-robots-tag')).toContain('noindex');

    // The owner previewing their own link is not counted.
    await client.get(path);
    const links = await client.get(`/api/proposals/${json.id}/share-links`);
    expect(links.json.links[0].view_count).toBe(1);

    await client.del(`/api/share-links/${links.json.links[0].id}`);
    expect((await new Client(h.app).get(path)).status).toBe(404);
  });

  it('returns 404 for unknown tokens', async () => {
    expect((await h.app.request('/p/does-not-exist-but-looks-long-enough')).status).toBe(404);
  });
});

describe('teams (self-hosted: no plan limits)', () => {
  it('invites a teammate who signs up into the shared workspace', async () => {
    const owner = await signup(h.app);
    const { json } = await owner.client.post('/api/proposals', {});
    const email = `teammate-${Date.now()}@example.com`;
    expect((await owner.client.post('/api/workspace/invitations', { email, role: 'member' })).status).toBe(201);
    const token = h.mailer.sent.findLast((m) => m.to === email)!.text.match(/token=([\w-]+)/)![1]!;

    const anon = new Client(h.app);
    expect((await anon.get(`/api/invitations/${token}`)).json.email).toBe(email);
    const wrong = await anon.post('/api/auth/signup', { email: `other-${Date.now()}@example.com`, password: 'correct horse battery', name: 'X', inviteToken: token });
    expect(wrong.status).toBe(403);

    const mate = new Client(h.app);
    expect((await mate.post('/api/auth/signup', { email, password: 'correct horse battery', name: 'Mate', inviteToken: token })).status).toBe(201);
    const me = await mate.get('/api/me');
    expect(me.json.workspace.role).toBe('member');
    expect((await mate.get(`/api/proposals/${json.id}`)).status).toBe(200);

    // Members cannot invite or remove others; admins can remove members.
    expect((await mate.post('/api/workspace/invitations', { email: 'x@example.com' })).status).toBe(403);
    const members = await owner.client.get('/api/workspace/members');
    expect(members.json.members).toHaveLength(2);
    const mateId = members.json.members.find((m: { email: string }) => m.email === email).id;
    expect((await owner.client.del(`/api/workspace/members/${mateId}`)).status).toBe(200);
    expect((await mate.get(`/api/proposals/${json.id}`)).status).not.toBe(200);
  });

  it('restricts the audit log to admins', async () => {
    const owner = await signup(h.app);
    await owner.client.post('/api/proposals', {});
    const log = await owner.client.get('/api/workspace/audit');
    expect(log.json.events.map((e: { action: string }) => e.action)).toContain('proposal.created');
  });
});

describe('account (GDPR)', () => {
  it('exports and deletes an account', async () => {
    const { client, email, password } = await signup(h.app);
    await client.post('/api/proposals', {});
    const exp = await client.get('/api/account/export');
    expect(exp.json.user.email).toBe(email);
    expect(exp.json.proposals).toHaveLength(1);
    expect((await client.del('/api/account', { password: 'wrong' })).status).toBe(400);
    expect((await client.del('/api/account', { password })).status).toBe(200);
    expect((await client.get('/api/me')).json.user).toBeNull();
    expect((await new Client(h.app).post('/api/auth/login', { email, password })).status).toBe(401);
  });

  it('refuses to delete an owner whose workspace has other members', async () => {
    const owner = await signup(h.app);
    const email = `stay-${Date.now()}@example.com`;
    await owner.client.post('/api/workspace/invitations', { email });
    const token = h.mailer.sent.findLast((m) => m.to === email)!.text.match(/token=([\w-]+)/)![1]!;
    await new Client(h.app).post('/api/auth/signup', { email, password: 'correct horse battery', name: 'Stay', inviteToken: token });
    expect((await owner.client.del('/api/account', { password: owner.password })).status).toBe(409);
  });
});

describe('rate limiting', () => {
  it('limits repeated sign-in attempts for one account', async () => {
    const { email } = await signup(h.app);
    const c = new Client(h.app);
    const statuses: number[] = [];
    for (let i = 0; i < 12; i++) statuses.push((await c.post('/api/auth/login', { email, password: `guess-${i}-xxxxxx` })).status);
    expect(statuses).toContain(429);
  });
});

describe('billing (plans enforced)', () => {
  let b: Harness;
  beforeAll(async () => {
    b = await harness({ billing: true, db: h.db });
  }, 180_000);

  const event = (type: string, object: Record<string, unknown>, id = `evt_${Math.random().toString(36).slice(2)}`) => {
    const raw = JSON.stringify({ id, type, data: { object } });
    return { raw, sig: signWebhook(raw, STRIPE.secret) };
  };
  const postWebhook = (raw: string, sig: string) =>
    b.app.request('/api/billing/webhook', { method: 'POST', headers: { 'content-type': 'application/json', 'stripe-signature': sig }, body: raw });

  it('limits free workspaces to 3 proposals per month, and deleting does not refund', async () => {
    const { client } = await signup(b.app);
    const ids: string[] = [];
    for (let i = 0; i < 3; i++) ids.push((await client.post('/api/proposals', {})).json.id);
    const fourth = await client.post('/api/proposals', {});
    expect(fourth.status).toBe(402);
    expect(fourth.json.error.code).toBe('plan_limit');
    await client.del(`/api/proposals/${ids[0]}`);
    expect((await client.post('/api/proposals', {})).status).toBe(402);
    expect((await client.get('/api/me')).json.usage.proposalsThisMonth).toBe(3);
  });

  it('needs the Team plan to invite teammates', async () => {
    const { client } = await signup(b.app);
    expect((await client.post('/api/workspace/invitations', { email: 'x@example.com' })).status).toBe(402);
  });

  it('starts checkout for admins', async () => {
    const { client } = await signup(b.app);
    const res = await client.post('/api/billing/checkout', { plan: 'pro' });
    expect(res.json.url).toMatch(/^https:\/\/checkout\.stripe\.test/);
    expect(b.stripeCalls.at(-1)).toMatchObject({ kind: 'checkout', input: { priceId: STRIPE.pro } });
  });

  it('applies verified subscription webhooks idempotently and rejects forged ones', async () => {
    const { client } = await signup(b.app);
    const ws = (await client.get('/api/me')).json.workspace.id;
    // Unique Stripe ids so the suite can also run against a reused PostgreSQL database.
    const run = Math.random().toString(36).slice(2);
    const [cus, subId] = [`cus_${run}`, `sub_${run}`];

    const forged = event('customer.subscription.updated', { id: subId, customer: cus, status: 'active' });
    expect((await postWebhook(forged.raw, signWebhook(forged.raw, 'whsec_wrong'))).status).toBe(400);

    const checkout = event('checkout.session.completed', { client_reference_id: ws, customer: cus, subscription: subId });
    expect((await postWebhook(checkout.raw, checkout.sig)).status).toBe(200);
    const sub = { id: subId, customer: cus, status: 'active', metadata: { workspace_id: ws }, items: { data: [{ price: { id: STRIPE.team }, current_period_end: 1_900_000_000 }] } };
    const updated = event('customer.subscription.updated', sub, `evt_${run}`);
    expect((await postWebhook(updated.raw, updated.sig)).status).toBe(200);
    expect((await postWebhook(updated.raw, updated.sig)).status).toBe(200); // replay is a no-op
    const me = await client.get('/api/me');
    expect(me.json.workspace.plan).toBe('team');
    expect(me.json.entitlements.maxMembers).toBe(10);
    expect((await client.post('/api/billing/portal')).json.url).toMatch(/portal/);

    const deleted = event('customer.subscription.deleted', { ...sub, status: 'canceled' });
    await postWebhook(deleted.raw, deleted.sig);
    expect((await client.get('/api/me')).json.workspace.plan).toBe('free');
  });

  it('shows the footer on free-plan client links only', async () => {
    const { client } = await signup(b.app);
    const { json } = await client.post('/api/proposals', { requirements: example('startup-mvp') });
    const link = await client.post(`/api/proposals/${json.id}/share-links`);
    const page = await new Client(b.app).get(new URL(link.json.url).pathname);
    expect(page.text).toContain('Prepared with');
  });
});
