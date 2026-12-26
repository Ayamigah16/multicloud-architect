import { Hono, type Context, type MiddlewareHandler } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { deleteCookie, getCookie, setCookie } from 'hono/cookie';
import { secureHeaders } from 'hono/secure-headers';
import { z } from 'zod';
import { generateProposal } from '../core/engine';
import { PLANS, entitlementsFor, type PlanId } from '../core/plans';
import { DEFAULT_REQUIREMENTS, deepMerge, parseRequirements } from '../core/requirements';
import { renderHtml } from '../document/html';
import type { Config } from './config';
import type { Db, Queryable } from './db';
import type { Logger } from './logger';
import type { Mailer } from './mailer';
import { RateLimiter, dummyPasswordHash, hashPassword, newToken, sha256, verifyPassword } from './security';
import { WebhookSignatureError, subscriptionState, verifyWebhook, type StripeClient } from './stripe';

export type Role = 'owner' | 'admin' | 'member';

export interface Deps {
  db: Db;
  config: Config;
  log: Logger;
  mailer: Mailer;
  stripe?: StripeClient;
}

interface AuthUser {
  id: string;
  email: string;
  name: string;
  workspaceId: string;
  role: Role;
  plan: PlanId;
  tokenHash: string;
}

type AppEnv = { Variables: { requestId: string; ip: string; user: AuthUser | null } };
type Ctx = Context<AppEnv>;

/** API error with a stable machine-readable code for the client. */
export class ApiError extends Error {
  constructor(
    readonly status: 400 | 401 | 402 | 403 | 404 | 409 | 413 | 415 | 422 | 429 | 500 | 503,
    readonly code: string,
    message: string,
    readonly details?: unknown,
  ) {
    super(message);
  }
}

const uuid = z.string().uuid();
const email = z.string().trim().toLowerCase().email().max(254);
const password = z.string().min(10, 'Use at least 10 characters').max(200);
const hex = z.string().regex(/^#[0-9a-fA-F]{6}$/);
const branding = z
  .object({
    accentColor: hex.optional(),
    company: z.string().max(120).optional(),
    consultantName: z.string().max(120).optional(),
    email: z.string().max(200).optional(),
    dailyRateUsd: z.number().min(0).max(20000).optional(),
  })
  .strict();
const requirementsBody = z.record(z.string(), z.unknown());
const proposalStatus = z.enum(['draft', 'sent', 'won', 'lost', 'archived']);

const ROLE_RANK: Record<Role, number> = { member: 1, admin: 2, owner: 3 };
const DEFAULT_ACCENT = DEFAULT_REQUIREMENTS.branding.accentColor;

export function createApp(deps: Deps) {
  const { db, config, log, mailer } = deps;
  const app = new Hono<AppEnv>();
  const cookieName = config.secureCookies ? '__Host-mca_session' : 'mca_session';
  const authLimiter = new RateLimiter(20, 10 * 60_000);
  const loginEmailLimiter = new RateLimiter(10, 15 * 60_000);
  const apiLimiter = new RateLimiter(600, 60_000);
  const shareLimiter = new RateLimiter(120, 60_000);

  // ------------------------------------------------------------------ cross-cutting middleware
  app.use('*', async (c, next) => {
    const started = performance.now();
    const requestId = c.req.header('x-request-id')?.slice(0, 64) || crypto.randomUUID();
    c.set('requestId', requestId);
    c.set('ip', clientIp(c, config.TRUST_PROXY));
    c.set('user', null);
    await next();
    c.header('x-request-id', requestId);
    const path = new URL(c.req.url).pathname;
    if (path !== '/healthz') {
      log.info('http', {
        requestId,
        method: c.req.method,
        // Share tokens are credentials: never write them to logs.
        path: path.startsWith('/p/') ? '/p/:token' : path,
        status: c.res.status,
        ms: Math.round(performance.now() - started),
      });
    }
  });

  const baseHeaders: NonNullable<Parameters<typeof secureHeaders>[0]> = {
    strictTransportSecurity: config.secureCookies ? 'max-age=63072000; includeSubDomains' : false,
    xFrameOptions: 'DENY',
    referrerPolicy: 'strict-origin-when-cross-origin',
    crossOriginEmbedderPolicy: false,
    permissionsPolicy: { camera: [], microphone: [], geolocation: [] },
  };
  const appHeaders = secureHeaders({
    ...baseHeaders,
    contentSecurityPolicy: {
      defaultSrc: ["'self'"],
      scriptSrc: ["'self'"],
      // Proposal previews render the self-contained document (inline <style>) in a srcdoc iframe.
      styleSrc: ["'self'", "'unsafe-inline'"],
      imgSrc: ["'self'", 'data:', 'blob:'],
      connectSrc: ["'self'"],
      frameSrc: ["'self'"],
      objectSrc: ["'none'"],
      baseUri: ["'self'"],
      formAction: ["'self'"],
      frameAncestors: ["'none'"],
    },
  });
  // Client-facing proposal pages are static documents: no scripts, inline styles, data: images only.
  const sharePageHeaders = secureHeaders({
    ...baseHeaders,
    referrerPolicy: 'no-referrer',
    contentSecurityPolicy: {
      defaultSrc: ["'none'"],
      styleSrc: ["'unsafe-inline'"],
      imgSrc: ['data:'],
      baseUri: ["'none'"],
      formAction: ["'none'"],
      frameAncestors: ["'none'"],
    },
  });
  app.use('*', (c, next) => (new URL(c.req.url).pathname.startsWith('/p/') ? sharePageHeaders(c, next) : appHeaders(c, next)));

  app.onError((err, c) => {
    if (err instanceof ApiError) {
      return c.json({ error: { code: err.code, message: err.message, details: err.details } }, err.status);
    }
    log.error('unhandled', { requestId: c.get('requestId'), error: err.message, stack: err.stack });
    return c.json({ error: { code: 'internal', message: 'Something went wrong. Please try again.' } }, 500);
  });

  // ------------------------------------------------------------------ health
  app.get('/healthz', (c) => c.json({ status: 'ok' }));
  app.get('/readyz', async (c) => {
    try {
      await db.ping();
      return c.json({ status: 'ready' });
    } catch {
      return c.json({ status: 'unavailable' }, 503);
    }
  });

  // ------------------------------------------------------------------ API guards
  const api = new Hono<AppEnv>();

  api.use('*', bodyLimit({ maxSize: 1024 * 1024, onError: () => { throw new ApiError(413, 'payload_too_large', 'Request body is too large.'); } }));

  // CSRF: browsers send Origin on cross-site requests; reject any that is not ours. Bodies must be
  // JSON so a cross-site HTML form (text/plain, urlencoded) can never reach a handler.
  api.use('*', async (c, next) => {
    const method = c.req.method;
    if (method !== 'GET' && method !== 'HEAD' && method !== 'OPTIONS' && !c.req.path.endsWith('/billing/webhook')) {
      const origin = c.req.header('origin');
      if (origin && origin !== config.origin) {
        // Usually a misconfigured APP_URL behind a proxy; say so in the logs.
        log.warn('csrf.origin_mismatch', { requestId: c.get('requestId'), origin, expected: config.origin });
        throw new ApiError(403, 'bad_origin', 'Cross-site request rejected.');
      }
      // Browsers label every cross-site body (text/plain, urlencoded, multipart); only JSON is accepted.
      const type = c.req.header('content-type');
      if (type && !type.toLowerCase().startsWith('application/json')) {
        throw new ApiError(415, 'unsupported_media_type', 'Send JSON (application/json).');
      }
    }
    await next();
  });

  // Resolve the session on every API request.
  api.use('*', async (c, next) => {
    const token = getCookie(c, cookieName);
    if (token) c.set('user', await loadSession(db, sha256(token)));
    const key = c.get('user')?.id ?? c.get('ip');
    const retry = apiLimiter.check(`api:${key}`);
    if (retry) {
      c.header('retry-after', String(retry));
      throw new ApiError(429, 'rate_limited', 'Too many requests. Please slow down.');
    }
    await next();
  });

  const requireUser = (c: Ctx): AuthUser => {
    const u = c.get('user');
    if (!u) throw new ApiError(401, 'unauthenticated', 'Please sign in.');
    return u;
  };
  const requireRole = (c: Ctx, role: Role): AuthUser => {
    const u = requireUser(c);
    if (ROLE_RANK[u.role] < ROLE_RANK[role]) throw new ApiError(403, 'forbidden', `This action needs the ${role} role.`);
    return u;
  };
  const limitAuth: MiddlewareHandler<AppEnv> = async (c, next) => {
    const retry = authLimiter.check(`auth:${c.get('ip')}`);
    if (retry) {
      c.header('retry-after', String(retry));
      throw new ApiError(429, 'rate_limited', 'Too many attempts. Please wait a few minutes and try again.');
    }
    await next();
  };
  const ent = (plan: PlanId) => entitlementsFor(plan, config.billingEnabled);

  async function startSession(c: Ctx, userId: string, workspaceId: string) {
    const token = newToken();
    const expires = new Date(Date.now() + config.SESSION_TTL_DAYS * 86_400_000);
    await db.query('INSERT INTO sessions (token_hash, user_id, workspace_id, expires_at, user_agent, ip) VALUES ($1, $2, $3, $4, $5, $6)', [
      sha256(token),
      userId,
      workspaceId,
      expires,
      c.req.header('user-agent')?.slice(0, 300) ?? null,
      c.get('ip'),
    ]);
    setCookie(c, cookieName, token, {
      httpOnly: true,
      secure: config.secureCookies,
      sameSite: 'Lax',
      path: '/',
      expires,
    });
  }

  async function audit(q: Queryable, c: Ctx, action: string, e: { workspaceId?: string | null; userId?: string | null; target?: string; meta?: unknown } = {}) {
    const u = c.get('user');
    await q.query('INSERT INTO audit_events (workspace_id, user_id, action, target, meta, ip) VALUES ($1, $2, $3, $4, $5::jsonb, $6)', [
      e.workspaceId === undefined ? (u?.workspaceId ?? null) : e.workspaceId,
      e.userId === undefined ? (u?.id ?? null) : e.userId,
      action,
      e.target ?? null,
      JSON.stringify(e.meta ?? {}),
      c.get('ip'),
    ]);
  }

  // ------------------------------------------------------------------ auth
  api.post('/auth/signup', limitAuth, async (c) => {
    const input = await body(
      c,
      z.object({
        email,
        password,
        name: z.string().trim().min(1, 'Tell us your name').max(120),
        workspaceName: z.string().trim().max(120).optional(),
        inviteToken: z.string().max(200).optional(),
      }),
    );
    const existing = await db.query('SELECT 1 FROM users WHERE lower(email) = $1', [input.email]);
    if (existing.length) throw new ApiError(409, 'email_taken', 'An account with this email already exists. Sign in instead.');
    const hash = await hashPassword(input.password);
    const { userId, workspaceId } = await db.tx(async (q) => {
      const [user] = await q.query<{ id: string }>('INSERT INTO users (email, name, password_hash) VALUES ($1, $2, $3) RETURNING id', [
        input.email,
        input.name,
        hash,
      ]);
      if (input.inviteToken) {
        const invite = await claimInvite(q, input.inviteToken, input.email);
        await q.query('INSERT INTO memberships (workspace_id, user_id, role) VALUES ($1, $2, $3)', [invite.workspace_id, user!.id, invite.role]);
        return { userId: user!.id, workspaceId: invite.workspace_id };
      }
      const [ws] = await q.query<{ id: string }>('INSERT INTO workspaces (name, branding) VALUES ($1, $2::jsonb) RETURNING id', [
        input.workspaceName || `${input.name.split(' ')[0]}'s workspace`,
        JSON.stringify({ consultantName: input.name, email: input.email }),
      ]);
      await q.query("INSERT INTO memberships (workspace_id, user_id, role) VALUES ($1, $2, 'owner')", [ws!.id, user!.id]);
      return { userId: user!.id, workspaceId: ws!.id };
    });
    await startSession(c, userId, workspaceId);
    await audit(db, c, 'auth.signup', { workspaceId, userId });
    return c.json({ ok: true }, 201);
  });

  api.post('/auth/login', limitAuth, async (c) => {
    const input = await body(c, z.object({ email, password: z.string().max(200) }));
    const retry = loginEmailLimiter.check(`login:${input.email}`);
    if (retry) {
      c.header('retry-after', String(retry));
      throw new ApiError(429, 'rate_limited', 'Too many sign-in attempts for this account. Please wait and try again.');
    }
    const [user] = await db.query<{ id: string; password_hash: string }>('SELECT id, password_hash FROM users WHERE lower(email) = $1', [input.email]);
    // Always run a hash comparison so response time does not reveal whether the account exists.
    const ok = await verifyPassword(input.password, user?.password_hash ?? (await dummyPasswordHash()));
    if (!user || !ok) {
      await audit(db, c, 'auth.login_failed', { workspaceId: null, userId: user?.id ?? null, meta: { email: input.email } });
      throw new ApiError(401, 'invalid_credentials', 'Email or password is incorrect.');
    }
    const [m] = await db.query<{ workspace_id: string }>('SELECT workspace_id FROM memberships WHERE user_id = $1 ORDER BY created_at LIMIT 1', [user.id]);
    if (!m) throw new ApiError(403, 'no_workspace', 'This account has no workspace.');
    await startSession(c, user.id, m.workspace_id);
    await audit(db, c, 'auth.login', { workspaceId: m.workspace_id, userId: user.id });
    return c.json({ ok: true });
  });

  api.post('/auth/logout', async (c) => {
    const token = getCookie(c, cookieName);
    if (token) await db.query('DELETE FROM sessions WHERE token_hash = $1', [sha256(token)]);
    deleteCookie(c, cookieName, { path: '/', secure: config.secureCookies });
    return c.json({ ok: true });
  });

  api.post('/auth/forgot-password', limitAuth, async (c) => {
    const input = await body(c, z.object({ email }));
    const [user] = await db.query<{ id: string }>('SELECT id FROM users WHERE lower(email) = $1', [input.email]);
    if (user) {
      const token = newToken();
      await db.query('INSERT INTO password_resets (token_hash, user_id, expires_at) VALUES ($1, $2, $3)', [sha256(token), user.id, new Date(Date.now() + 3_600_000)]);
      await mailer.send({
        to: input.email,
        subject: 'Reset your Multicloud Architect password',
        text: `Someone (hopefully you) asked to reset your password.\n\nReset it here within the next hour:\n${config.APP_URL}/reset-password?token=${token}\n\nIf you did not ask for this, you can ignore this email.`,
      });
      await audit(db, c, 'auth.password_reset_requested', { workspaceId: null, userId: user.id });
    }
    // Same response either way, so this endpoint cannot be used to discover accounts.
    return c.json({ ok: true });
  });

  api.post('/auth/reset-password', limitAuth, async (c) => {
    const input = await body(c, z.object({ token: z.string().min(10).max(200), password }));
    const hash = await hashPassword(input.password);
    const userId = await db.tx(async (q) => {
      const [reset] = await q.query<{ user_id: string }>(
        'UPDATE password_resets SET used_at = now() WHERE token_hash = $1 AND used_at IS NULL AND expires_at > now() RETURNING user_id',
        [sha256(input.token)],
      );
      if (!reset) throw new ApiError(400, 'invalid_token', 'This reset link is invalid or has expired. Request a new one.');
      await q.query('UPDATE users SET password_hash = $1 WHERE id = $2', [hash, reset.user_id]);
      // Changing the password signs out every existing session.
      await q.query('DELETE FROM sessions WHERE user_id = $1', [reset.user_id]);
      return reset.user_id;
    });
    await audit(db, c, 'auth.password_reset', { workspaceId: null, userId });
    return c.json({ ok: true });
  });

  // ------------------------------------------------------------------ current user
  api.get('/me', async (c) => {
    const u = c.get('user');
    if (!u) return c.json({ user: null, billingEnabled: config.billingEnabled });
    const [ws] = await db.query<{ id: string; name: string; plan: PlanId; branding: Record<string, unknown>; subscription_status: string | null }>(
      'SELECT id, name, plan, branding, subscription_status FROM workspaces WHERE id = $1',
      [u.workspaceId],
    );
    const workspaces = await db.query<{ id: string; name: string; role: Role }>(
      'SELECT w.id, w.name, m.role FROM memberships m JOIN workspaces w ON w.id = m.workspace_id WHERE m.user_id = $1 ORDER BY w.name',
      [u.id],
    );
    return c.json({
      user: { id: u.id, email: u.email, name: u.name },
      workspace: { ...ws, role: u.role },
      workspaces,
      billingEnabled: config.billingEnabled,
      entitlements: ent(u.plan),
      usage: { proposalsThisMonth: await proposalsCreatedThisMonth(db, u.workspaceId) },
    });
  });

  api.patch('/me', async (c) => {
    const u = requireUser(c);
    const input = await body(c, z.object({ name: z.string().trim().min(1).max(120) }));
    await db.query('UPDATE users SET name = $1 WHERE id = $2', [input.name, u.id]);
    return c.json({ ok: true });
  });

  api.post('/me/password', limitAuth, async (c) => {
    const u = requireUser(c);
    const input = await body(c, z.object({ currentPassword: z.string().max(200), newPassword: password }));
    const [row] = await db.query<{ password_hash: string }>('SELECT password_hash FROM users WHERE id = $1', [u.id]);
    if (!row || !(await verifyPassword(input.currentPassword, row.password_hash))) {
      throw new ApiError(400, 'invalid_credentials', 'Your current password is incorrect.');
    }
    await db.query('UPDATE users SET password_hash = $1 WHERE id = $2', [await hashPassword(input.newPassword), u.id]);
    // Keep this session; sign out everywhere else.
    await db.query('DELETE FROM sessions WHERE user_id = $1 AND token_hash <> $2', [u.id, u.tokenHash]);
    await audit(db, c, 'auth.password_changed');
    return c.json({ ok: true });
  });

  api.post('/session/workspace', async (c) => {
    const u = requireUser(c);
    const input = await body(c, z.object({ workspaceId: uuid }));
    const [m] = await db.query('SELECT 1 FROM memberships WHERE user_id = $1 AND workspace_id = $2', [u.id, input.workspaceId]);
    if (!m) throw new ApiError(404, 'not_found', 'Workspace not found.');
    await db.query('UPDATE sessions SET workspace_id = $1 WHERE token_hash = $2', [input.workspaceId, u.tokenHash]);
    return c.json({ ok: true });
  });

  // ------------------------------------------------------------------ workspace
  api.patch('/workspace', async (c) => {
    const u = requireRole(c, 'admin');
    const input = await body(c, z.object({ name: z.string().trim().min(1).max(120).optional(), branding: branding.optional() }));
    if (input.name) await db.query('UPDATE workspaces SET name = $1 WHERE id = $2', [input.name, u.workspaceId]);
    if (input.branding) {
      await db.query("UPDATE workspaces SET branding = branding || $1::jsonb WHERE id = $2", [JSON.stringify(input.branding), u.workspaceId]);
    }
    await audit(db, c, 'workspace.updated', { meta: { fields: Object.keys(input) } });
    return c.json({ ok: true });
  });

  api.get('/workspace/members', async (c) => {
    const u = requireUser(c);
    const members = await db.query(
      'SELECT u.id, u.email, u.name, m.role, m.created_at FROM memberships m JOIN users u ON u.id = m.user_id WHERE m.workspace_id = $1 ORDER BY m.created_at',
      [u.workspaceId],
    );
    const invitations =
      ROLE_RANK[u.role] >= ROLE_RANK.admin
        ? await db.query(
            'SELECT id, email, role, expires_at, created_at FROM invitations WHERE workspace_id = $1 AND accepted_at IS NULL AND expires_at > now() ORDER BY created_at',
            [u.workspaceId],
          )
        : [];
    return c.json({ members, invitations, maxMembers: ent(u.plan).maxMembers });
  });

  api.post('/workspace/invitations', async (c) => {
    const u = requireRole(c, 'admin');
    const input = await body(c, z.object({ email, role: z.enum(['admin', 'member']).default('member') }));
    const [{ n } = { n: 0 }] = await db.query<{ n: number }>(
      `SELECT (SELECT count(*) FROM memberships WHERE workspace_id = $1)
            + (SELECT count(*) FROM invitations WHERE workspace_id = $1 AND accepted_at IS NULL AND expires_at > now()) AS n`,
      [u.workspaceId],
    );
    const max = ent(u.plan).maxMembers;
    if (Number(n) >= max) {
      throw new ApiError(402, 'plan_limit', max <= 1 ? 'Inviting teammates needs the Team plan.' : `Your plan allows ${max} members.`);
    }
    const already = await db.query(
      'SELECT 1 FROM memberships m JOIN users x ON x.id = m.user_id WHERE m.workspace_id = $1 AND lower(x.email) = $2',
      [u.workspaceId, input.email],
    );
    if (already.length) throw new ApiError(409, 'already_member', 'That person is already in this workspace.');
    const token = newToken();
    const [inv] = await db.query<{ id: string }>(
      'INSERT INTO invitations (workspace_id, email, role, token_hash, invited_by, expires_at) VALUES ($1, $2, $3, $4, $5, $6) RETURNING id',
      [u.workspaceId, input.email, input.role, sha256(token), u.id, new Date(Date.now() + 7 * 86_400_000)],
    );
    const [ws] = await db.query<{ name: string }>('SELECT name FROM workspaces WHERE id = $1', [u.workspaceId]);
    await mailer.send({
      to: input.email,
      subject: `${u.name || u.email} invited you to ${ws!.name} on Multicloud Architect`,
      text: `${u.name || u.email} invited you to join the "${ws!.name}" workspace.\n\nAccept the invitation within 7 days:\n${config.APP_URL}/invite?token=${token}`,
    });
    await audit(db, c, 'member.invited', { target: input.email, meta: { role: input.role } });
    return c.json({ id: inv!.id }, 201);
  });

  api.delete('/workspace/invitations/:id', async (c) => {
    const u = requireRole(c, 'admin');
    const id = param(c, 'id');
    await db.query('DELETE FROM invitations WHERE id = $1 AND workspace_id = $2', [id, u.workspaceId]);
    await audit(db, c, 'member.invitation_revoked', { target: id });
    return c.json({ ok: true });
  });

  api.delete('/workspace/members/:userId', async (c) => {
    const u = requireUser(c);
    const target = param(c, 'userId');
    const self = target === u.id;
    if (!self && ROLE_RANK[u.role] < ROLE_RANK.admin) throw new ApiError(403, 'forbidden', 'Only admins can remove members.');
    const [m] = await db.query<{ role: Role }>('SELECT role FROM memberships WHERE workspace_id = $1 AND user_id = $2', [u.workspaceId, target]);
    if (!m) throw new ApiError(404, 'not_found', 'Member not found.');
    if (m.role === 'owner') throw new ApiError(409, 'owner', 'The workspace owner cannot be removed.');
    await db.query('DELETE FROM memberships WHERE workspace_id = $1 AND user_id = $2', [u.workspaceId, target]);
    await db.query('UPDATE sessions SET workspace_id = NULL WHERE user_id = $1 AND workspace_id = $2', [target, u.workspaceId]);
    await audit(db, c, self ? 'member.left' : 'member.removed', { target });
    return c.json({ ok: true });
  });

  api.get('/workspace/audit', async (c) => {
    const u = requireRole(c, 'admin');
    const events = await db.query(
      `SELECT e.action, e.target, e.meta, e.created_at, x.email AS actor
         FROM audit_events e LEFT JOIN users x ON x.id = e.user_id
        WHERE e.workspace_id = $1 ORDER BY e.created_at DESC LIMIT 100`,
      [u.workspaceId],
    );
    return c.json({ events });
  });

  api.get('/invitations/:token', async (c) => {
    const [inv] = await db.query<{ email: string; workspace: string }>(
      `SELECT i.email, w.name AS workspace FROM invitations i JOIN workspaces w ON w.id = i.workspace_id
        WHERE i.token_hash = $1 AND i.accepted_at IS NULL AND i.expires_at > now()`,
      [sha256(c.req.param('token'))],
    );
    if (!inv) throw new ApiError(404, 'invalid_invitation', 'This invitation is invalid or has expired.');
    return c.json(inv);
  });

  api.post('/invitations/accept', async (c) => {
    const u = requireUser(c);
    const input = await body(c, z.object({ token: z.string().max(200) }));
    const workspaceId = await db.tx(async (q) => {
      const invite = await claimInvite(q, input.token, u.email);
      await q.query('INSERT INTO memberships (workspace_id, user_id, role) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING', [invite.workspace_id, u.id, invite.role]);
      return invite.workspace_id;
    });
    await db.query('UPDATE sessions SET workspace_id = $1 WHERE token_hash = $2', [workspaceId, u.tokenHash]);
    await audit(db, c, 'member.joined', { workspaceId });
    return c.json({ ok: true });
  });

  // ------------------------------------------------------------------ proposals
  const proposalColumns = 'p.id, p.title, p.client, p.status, p.summary, p.version, p.created_at, p.updated_at, x.name AS created_by_name';

  api.get('/proposals', async (c) => {
    const u = requireUser(c);
    const status = c.req.query('status');
    const q = c.req.query('q')?.trim().slice(0, 100);
    const params: unknown[] = [u.workspaceId];
    let where = 'p.workspace_id = $1';
    if (status && proposalStatus.safeParse(status).success) {
      params.push(status);
      where += ` AND p.status = $${params.length}`;
    } else {
      where += " AND p.status <> 'archived'";
    }
    if (q) {
      params.push(`%${q.replace(/[\\%_]/g, (m) => `\\${m}`)}%`);
      where += ` AND (p.title ILIKE $${params.length} OR p.client ILIKE $${params.length})`;
    }
    const proposals = await db.query(
      `SELECT ${proposalColumns},
              (SELECT coalesce(sum(view_count), 0)::int FROM share_links s WHERE s.proposal_id = p.id) AS views
         FROM proposals p LEFT JOIN users x ON x.id = p.created_by
        WHERE ${where} ORDER BY p.updated_at DESC LIMIT 200`,
      params,
    );
    return c.json({ proposals });
  });

  async function assertProposalQuota(workspaceId: string, plan: PlanId) {
    const limit = ent(plan).proposalsPerMonth;
    if (limit === null) return;
    const used = await proposalsCreatedThisMonth(db, workspaceId);
    if (used >= limit) {
      throw new ApiError(402, 'plan_limit', `You've used all ${limit} proposals included this month. Upgrade to Pro for unlimited proposals.`);
    }
  }

  api.post('/proposals', async (c) => {
    const u = requireUser(c);
    const input = await body(c, z.object({ requirements: requirementsBody.optional() }));
    await assertProposalQuota(u.workspaceId, u.plan);
    const [ws] = await db.query<{ branding: Record<string, unknown> }>('SELECT branding FROM workspaces WHERE id = $1', [u.workspaceId]);
    const b = ws?.branding ?? {};
    // Workspace defaults first, then whatever the caller supplied (e.g. an example or an import).
    const requirements = deepMerge(
      deepMerge(DEFAULT_REQUIREMENTS, {
        project: { name: 'Untitled proposal', client: 'New client' },
        consultant: { name: b.consultantName, company: b.company, email: b.email, dailyRateUsd: b.dailyRateUsd },
        branding: { accentColor: b.accentColor },
      }),
      input.requirements ?? {},
    );
    const row = await createProposal(db, u, requirements, {});
    await audit(db, c, 'proposal.created', { target: row.id });
    return c.json(row, 201);
  });

  api.get('/proposals/:id', async (c) => {
    const u = requireUser(c);
    const [p] = await db.query(
      `SELECT ${proposalColumns}, p.requirements, p.diagrams FROM proposals p LEFT JOIN users x ON x.id = p.created_by
        WHERE p.id = $1 AND p.workspace_id = $2`,
      [param(c, 'id'), u.workspaceId],
    );
    if (!p) throw new ApiError(404, 'not_found', 'Proposal not found.');
    return c.json(p);
  });

  api.put('/proposals/:id', async (c) => {
    const u = requireUser(c);
    const input = await body(
      c,
      z.object({ requirements: requirementsBody, diagrams: z.record(z.string(), z.unknown()).optional(), version: z.number().int().min(1) }),
    );
    const { title, client, summary } = describe(input.requirements);
    const [row] = await db.query<{ version: number; updated_at: string }>(
      `UPDATE proposals SET requirements = $1::jsonb, diagrams = coalesce($2::jsonb, diagrams), title = $3, client = $4, summary = $5::jsonb,
              version = version + 1, updated_at = now()
        WHERE id = $6 AND workspace_id = $7 AND version = $8 RETURNING version, updated_at`,
      [
        JSON.stringify(input.requirements),
        input.diagrams ? JSON.stringify(input.diagrams) : null,
        title,
        client,
        JSON.stringify(summary),
        param(c, 'id'),
        u.workspaceId,
        input.version,
      ],
    );
    if (!row) {
      const [current] = await db.query<{ version: number }>('SELECT version FROM proposals WHERE id = $1 AND workspace_id = $2', [param(c, 'id'), u.workspaceId]);
      if (!current) throw new ApiError(404, 'not_found', 'Proposal not found.');
      throw new ApiError(409, 'version_conflict', 'This proposal was changed elsewhere. Reload to get the latest version.', { version: current.version });
    }
    return c.json(row);
  });

  api.patch('/proposals/:id', async (c) => {
    const u = requireUser(c);
    const input = await body(c, z.object({ status: proposalStatus }));
    const rows = await db.query('UPDATE proposals SET status = $1, updated_at = now() WHERE id = $2 AND workspace_id = $3 RETURNING id', [
      input.status,
      param(c, 'id'),
      u.workspaceId,
    ]);
    if (!rows.length) throw new ApiError(404, 'not_found', 'Proposal not found.');
    await audit(db, c, 'proposal.status_changed', { target: param(c, 'id'), meta: { status: input.status } });
    return c.json({ ok: true });
  });

  api.post('/proposals/:id/duplicate', async (c) => {
    const u = requireUser(c);
    await assertProposalQuota(u.workspaceId, u.plan);
    const [src] = await db.query<{ requirements: Record<string, unknown>; diagrams: Record<string, unknown> }>(
      'SELECT requirements, diagrams FROM proposals WHERE id = $1 AND workspace_id = $2',
      [param(c, 'id'), u.workspaceId],
    );
    if (!src) throw new ApiError(404, 'not_found', 'Proposal not found.');
    const req = structuredClone(src.requirements) as { project?: { name?: string } };
    if (req.project) req.project.name = `${req.project.name ?? 'Proposal'} (copy)`.slice(0, 120);
    const row = await createProposal(db, u, req, src.diagrams);
    await audit(db, c, 'proposal.created', { target: row.id, meta: { duplicateOf: param(c, 'id') } });
    return c.json(row, 201);
  });

  api.delete('/proposals/:id', async (c) => {
    const u = requireUser(c);
    const [p] = await db.query<{ created_by: string | null }>('SELECT created_by FROM proposals WHERE id = $1 AND workspace_id = $2', [param(c, 'id'), u.workspaceId]);
    if (!p) throw new ApiError(404, 'not_found', 'Proposal not found.');
    if (p.created_by !== u.id && ROLE_RANK[u.role] < ROLE_RANK.admin) {
      throw new ApiError(403, 'forbidden', 'Only the author or an admin can delete this proposal.');
    }
    await db.query('DELETE FROM proposals WHERE id = $1 AND workspace_id = $2', [param(c, 'id'), u.workspaceId]);
    await audit(db, c, 'proposal.deleted', { target: param(c, 'id') });
    return c.json({ ok: true });
  });

  // ------------------------------------------------------------------ client share links
  api.get('/proposals/:id/share-links', async (c) => {
    const u = requireUser(c);
    const links = await db.query<{ token: string }>(
      `SELECT id, token, view_count, last_viewed_at, created_at FROM share_links
        WHERE proposal_id = $1 AND workspace_id = $2 AND revoked_at IS NULL ORDER BY created_at DESC`,
      [param(c, 'id'), u.workspaceId],
    );
    return c.json({ links: links.map((l) => ({ ...l, url: `${config.APP_URL}/p/${l.token}` })) });
  });

  api.post('/proposals/:id/share-links', async (c) => {
    const u = requireUser(c);
    const [p] = await db.query('SELECT 1 FROM proposals WHERE id = $1 AND workspace_id = $2', [param(c, 'id'), u.workspaceId]);
    if (!p) throw new ApiError(404, 'not_found', 'Proposal not found.');
    const token = newToken();
    const [link] = await db.query<{ id: string }>(
      'INSERT INTO share_links (proposal_id, workspace_id, token, created_by) VALUES ($1, $2, $3, $4) RETURNING id',
      [param(c, 'id'), u.workspaceId, token, u.id],
    );
    await audit(db, c, 'share_link.created', { target: param(c, 'id') });
    return c.json({ id: link!.id, url: `${config.APP_URL}/p/${token}` }, 201);
  });

  api.delete('/share-links/:id', async (c) => {
    const u = requireUser(c);
    const rows = await db.query('UPDATE share_links SET revoked_at = now() WHERE id = $1 AND workspace_id = $2 AND revoked_at IS NULL RETURNING id', [
      param(c, 'id'),
      u.workspaceId,
    ]);
    if (!rows.length) throw new ApiError(404, 'not_found', 'Link not found.');
    await audit(db, c, 'share_link.revoked', { target: param(c, 'id') });
    return c.json({ ok: true });
  });

  // ------------------------------------------------------------------ billing
  api.get('/billing', async (c) => {
    const u = requireUser(c);
    const [ws] = await db.query('SELECT plan, subscription_status, current_period_end, stripe_customer_id IS NOT NULL AS has_customer FROM workspaces WHERE id = $1', [
      u.workspaceId,
    ]);
    return c.json({ enabled: config.billingEnabled, ...ws, plans: Object.values(PLANS) });
  });

  api.post('/billing/checkout', async (c) => {
    const u = requireRole(c, 'admin');
    if (!deps.stripe) throw new ApiError(404, 'billing_disabled', 'Billing is not enabled on this server.');
    const input = await body(c, z.object({ plan: z.enum(['pro', 'team']) }));
    const [ws] = await db.query<{ stripe_customer_id: string | null }>('SELECT stripe_customer_id FROM workspaces WHERE id = $1', [u.workspaceId]);
    const session = await deps.stripe.createCheckoutSession({
      priceId: input.plan === 'team' ? config.STRIPE_PRICE_TEAM! : config.STRIPE_PRICE_PRO!,
      workspaceId: u.workspaceId,
      customerId: ws?.stripe_customer_id,
      email: u.email,
      successUrl: `${config.APP_URL}/app/settings/billing?checkout=success`,
      cancelUrl: `${config.APP_URL}/app/settings/billing`,
    });
    await audit(db, c, 'billing.checkout_started', { meta: { plan: input.plan } });
    return c.json(session);
  });

  api.post('/billing/portal', async (c) => {
    const u = requireRole(c, 'admin');
    if (!deps.stripe) throw new ApiError(404, 'billing_disabled', 'Billing is not enabled on this server.');
    const [ws] = await db.query<{ stripe_customer_id: string | null }>('SELECT stripe_customer_id FROM workspaces WHERE id = $1', [u.workspaceId]);
    if (!ws?.stripe_customer_id) throw new ApiError(409, 'no_subscription', 'This workspace has no subscription yet.');
    return c.json(await deps.stripe.createPortalSession({ customerId: ws.stripe_customer_id, returnUrl: `${config.APP_URL}/app/settings/billing` }));
  });

  api.post('/billing/webhook', async (c) => {
    if (!config.STRIPE_WEBHOOK_SECRET) throw new ApiError(404, 'billing_disabled', 'Billing is not enabled on this server.');
    const raw = await c.req.text();
    let event: { id: string; type: string; data: { object: Record<string, unknown> } };
    try {
      event = verifyWebhook(raw, c.req.header('stripe-signature'), config.STRIPE_WEBHOOK_SECRET) as typeof event;
    } catch (err) {
      if (err instanceof WebhookSignatureError) throw new ApiError(400, 'bad_signature', err.message);
      throw err;
    }
    await db.tx(async (q) => {
      const fresh = await q.query('INSERT INTO stripe_events (id, type) VALUES ($1, $2) ON CONFLICT DO NOTHING RETURNING id', [event.id, event.type]);
      if (!fresh.length) return; // already processed
      const obj = event.data.object;
      if (event.type === 'checkout.session.completed') {
        await q.query('UPDATE workspaces SET stripe_customer_id = $1, stripe_subscription_id = $2 WHERE id = $3', [
          obj.customer,
          obj.subscription,
          obj.client_reference_id,
        ]);
      } else if (event.type.startsWith('customer.subscription.')) {
        const state = subscriptionState(obj as never, { pro: config.STRIPE_PRICE_PRO!, team: config.STRIPE_PRICE_TEAM! });
        const plan = event.type === 'customer.subscription.deleted' ? 'free' : state.plan;
        const workspaceId = (obj.metadata as Record<string, string> | undefined)?.workspace_id ?? null;
        await q.query(
          `UPDATE workspaces SET plan = $1, subscription_status = $2, current_period_end = $3, stripe_subscription_id = $4,
                  stripe_customer_id = coalesce(stripe_customer_id, $5)
            WHERE stripe_customer_id = $5 OR id = $6`,
          [plan, state.status, state.currentPeriodEnd, obj.id, obj.customer, workspaceId && uuid.safeParse(workspaceId).success ? workspaceId : null],
        );
      }
    });
    return c.json({ received: true });
  });

  // ------------------------------------------------------------------ account (GDPR)
  api.get('/account/export', async (c) => {
    const u = requireUser(c);
    const [user] = await db.query('SELECT id, email, name, created_at FROM users WHERE id = $1', [u.id]);
    const memberships = await db.query(
      'SELECT w.id, w.name, m.role, m.created_at FROM memberships m JOIN workspaces w ON w.id = m.workspace_id WHERE m.user_id = $1',
      [u.id],
    );
    const proposals = await db.query('SELECT id, workspace_id, title, client, status, requirements, diagrams, created_at, updated_at FROM proposals WHERE created_by = $1', [
      u.id,
    ]);
    c.header('content-disposition', 'attachment; filename="multicloud-architect-export.json"');
    return c.json({ exportedAt: new Date().toISOString(), user, memberships, proposals });
  });

  api.delete('/account', limitAuth, async (c) => {
    const u = requireUser(c);
    const input = await body(c, z.object({ password: z.string().max(200) }));
    const [row] = await db.query<{ password_hash: string }>('SELECT password_hash FROM users WHERE id = $1', [u.id]);
    if (!row || !(await verifyPassword(input.password, row.password_hash))) throw new ApiError(400, 'invalid_credentials', 'Password is incorrect.');
    await db.tx(async (q) => {
      const owned = await q.query<{ workspace_id: string; others: number }>(
        `SELECT m.workspace_id, (SELECT count(*) FROM memberships o WHERE o.workspace_id = m.workspace_id AND o.user_id <> $1)::int AS others
           FROM memberships m WHERE m.user_id = $1 AND m.role = 'owner'`,
        [u.id],
      );
      if (owned.some((w) => w.others > 0)) {
        throw new ApiError(409, 'owns_shared_workspace', 'You own a workspace with other members. Remove them or transfer ownership first.');
      }
      for (const w of owned) await q.query('DELETE FROM workspaces WHERE id = $1', [w.workspace_id]);
      await q.query('DELETE FROM users WHERE id = $1', [u.id]);
    });
    log.info('account.deleted', { userId: u.id });
    deleteCookie(c, cookieName, { path: '/', secure: config.secureCookies });
    return c.json({ ok: true });
  });

  api.all('*', () => {
    throw new ApiError(404, 'not_found', 'Unknown API endpoint.');
  });

  app.route('/api', api);

  // ------------------------------------------------------------------ public client view
  app.get('/p/:token', async (c) => {
    const retry = shareLimiter.check(`share:${c.get('ip')}`);
    if (retry) return c.text('Too many requests', 429);
    const token = c.req.param('token');
    const [row] = /^[A-Za-z0-9_-]{20,100}$/.test(token)
      ? await db.query<{
          link_id: string;
          workspace_id: string;
          requirements: unknown;
          diagrams: Record<string, never>;
          updated_at: Date;
          plan: PlanId;
          branding: Record<string, string>;
        }>(
          `SELECT s.id AS link_id, s.workspace_id, p.requirements, p.diagrams, p.updated_at, w.plan, w.branding
             FROM share_links s JOIN proposals p ON p.id = s.proposal_id JOIN workspaces w ON w.id = s.workspace_id
            WHERE s.token = $1 AND s.revoked_at IS NULL`,
          [token],
        )
      : [];
    c.header('x-robots-tag', 'noindex, nofollow');
    c.header('cache-control', 'private, no-store');
    if (!row) return c.html(notFoundPage(), 404);
    const parsed = parseRequirements(row.requirements);
    if (!parsed.ok) return c.html(notFoundPage('This proposal is still being prepared.'), 404);
    const e = ent(row.plan);
    const req = parsed.value;
    if (!e.customBranding) req.branding.accentColor = DEFAULT_ACCENT;
    let html = renderHtml(generateProposal(req, { now: new Date(row.updated_at) }), { diagrams: row.diagrams });
    if (!e.removeFooter) {
      html = html.replace(
        '</main>',
        `<p style="text-align:center;font:12px system-ui,sans-serif;color:#64708a;padding:16px">Prepared with <a href="${config.APP_URL}" style="color:inherit">Multicloud Architect</a></p></main>`,
      );
    }
    // Views by members of the owning workspace are not counted.
    const viewerToken = getCookie(c, cookieName);
    const viewer = viewerToken ? await loadSession(db, sha256(viewerToken)) : null;
    const internal = viewer ? (await db.query('SELECT 1 FROM memberships WHERE user_id = $1 AND workspace_id = $2', [viewer.id, row.workspace_id])).length > 0 : false;
    if (!internal) await db.query('UPDATE share_links SET view_count = view_count + 1, last_viewed_at = now() WHERE id = $1', [row.link_id]);
    return c.html(html);
  });

  return app;

  // ------------------------------------------------------------------ helpers
  async function createProposal(q: Queryable, u: AuthUser, requirements: unknown, diagrams: unknown) {
    const { title, client, summary } = describe(requirements);
    const [row] = await q.query<{ id: string; version: number }>(
      `INSERT INTO proposals (workspace_id, created_by, title, client, requirements, diagrams, summary)
       VALUES ($1, $2, $3, $4, $5::jsonb, $6::jsonb, $7::jsonb) RETURNING id, version`,
      [u.workspaceId, u.id, title, client, JSON.stringify(requirements), JSON.stringify(diagrams ?? {}), JSON.stringify(summary)],
    );
    return row!;
  }
}

/** Title, client and a dashboard summary of the generated options (when the requirements are valid). */
export function describe(requirements: unknown) {
  const r = requirements as { project?: { name?: unknown; client?: unknown } };
  const title = String(r?.project?.name ?? 'Untitled proposal').slice(0, 200) || 'Untitled proposal';
  const client = String(r?.project?.client ?? '').slice(0, 200);
  const parsed = parseRequirements(requirements);
  if (!parsed.ok) return { title, client, summary: { valid: false } };
  try {
    const p = generateProposal(parsed.value);
    return {
      title,
      client,
      summary: {
        valid: true,
        budget: parsed.value.budget.monthlyUsd,
        options: p.options.map((o) => ({ letter: o.letter, title: o.title, role: o.roleTitle, provider: o.provider.id, color: o.provider.color, monthly: Math.round(o.cost.monthly) })),
      },
    };
  } catch {
    return { title, client, summary: { valid: false } };
  }
}

async function loadSession(db: Db, tokenHash: string): Promise<AuthUser | null> {
  const [row] = await db.query<{ id: string; email: string; name: string; workspace_id: string | null; expires_at: Date }>(
    'SELECT u.id, u.email, u.name, s.workspace_id, s.expires_at FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = $1',
    [tokenHash],
  );
  if (!row) return null;
  if (new Date(row.expires_at).getTime() < Date.now()) {
    await db.query('DELETE FROM sessions WHERE token_hash = $1', [tokenHash]);
    return null;
  }
  // Use the session's workspace when the user is still a member, otherwise their first one.
  const [m] = await db.query<{ workspace_id: string; role: Role; plan: PlanId }>(
    `SELECT m.workspace_id, m.role, w.plan FROM memberships m JOIN workspaces w ON w.id = m.workspace_id
      WHERE m.user_id = $1 ORDER BY (m.workspace_id = $2) DESC, m.created_at LIMIT 1`,
    [row.id, row.workspace_id],
  );
  if (!m) return null;
  return { id: row.id, email: row.email, name: row.name, workspaceId: m.workspace_id, role: m.role, plan: m.plan, tokenHash };
}

async function claimInvite(q: Queryable, token: string, emailAddress: string) {
  const [invite] = await q.query<{ workspace_id: string; role: Role; email: string }>(
    'UPDATE invitations SET accepted_at = now() WHERE token_hash = $1 AND accepted_at IS NULL AND expires_at > now() RETURNING workspace_id, role, email',
    [sha256(token)],
  );
  if (!invite) throw new ApiError(400, 'invalid_invitation', 'This invitation is invalid or has expired.');
  if (invite.email.toLowerCase() !== emailAddress.toLowerCase()) {
    throw new ApiError(403, 'invitation_email_mismatch', `This invitation was sent to ${invite.email}. Sign in with that address to accept it.`);
  }
  return invite;
}

async function proposalsCreatedThisMonth(db: Queryable, workspaceId: string): Promise<number> {
  // Counted from the audit log so deleting a proposal does not hand back quota.
  const [row] = await db.query<{ n: number }>(
    "SELECT count(*)::int AS n FROM audit_events WHERE workspace_id = $1 AND action = 'proposal.created' AND created_at >= date_trunc('month', now())",
    [workspaceId],
  );
  return Number(row?.n ?? 0);
}

async function body<T extends z.ZodTypeAny>(c: Ctx, schema: T): Promise<z.output<T>> {
  let raw: unknown;
  try {
    raw = await c.req.json();
  } catch {
    throw new ApiError(400, 'invalid_json', 'Request body must be valid JSON.');
  }
  const parsed = schema.safeParse(raw);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message }));
    throw new ApiError(422, 'validation_failed', issues[0]?.message ?? 'Invalid request.', issues);
  }
  return parsed.data;
}

/** Route ids are UUIDs; anything else is treated as not found rather than a database error. */
function param(c: Ctx, name: string): string {
  const value = c.req.param(name) ?? '';
  if (!uuid.safeParse(value).success) throw new ApiError(404, 'not_found', 'Not found.');
  return value;
}

function clientIp(c: Ctx, trustProxy: boolean): string {
  if (trustProxy) {
    const forwarded = c.req.header('x-forwarded-for')?.split(',')[0]?.trim();
    if (forwarded) return forwarded;
  }
  const incoming = (c.env as { incoming?: { socket?: { remoteAddress?: string } } } | undefined)?.incoming;
  return incoming?.socket?.remoteAddress ?? 'unknown';
}

function notFoundPage(message = 'This link is invalid or has been revoked.'): string {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>Proposal unavailable</title>
<style>body{font:16px/1.5 system-ui,sans-serif;color:#18212f;background:#f3f5f9;display:grid;place-items:center;min-height:100vh;margin:0}main{background:#fff;padding:40px;border-radius:12px;max-width:420px;text-align:center;box-shadow:0 2px 20px rgba(0,0,0,.06)}h1{font-size:20px;margin:0 0 8px}p{color:#64708a;margin:0}</style></head>
<body><main><h1>Proposal unavailable</h1><p>${message}</p><p style="margin-top:12px">Ask the consultant who shared it for a new link.</p></main></body></html>`;
}
