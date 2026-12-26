import { createApp } from '../../src/server/app';
import { loadConfig } from '../../src/server/config';
import { connect, migrate, type Db } from '../../src/server/db';
import { createLogger } from '../../src/server/logger';
import { LogMailer } from '../../src/server/mailer';
import { setPasswordCost } from '../../src/server/security';
import type { StripeClient } from '../../src/server/stripe';

export const ORIGIN = 'http://localhost:8080';
export const STRIPE = { secret: 'whsec_test_secret', pro: 'price_pro_123', team: 'price_team_456' };

export interface Harness {
  app: ReturnType<typeof createApp>;
  db: Db;
  mailer: LogMailer;
  stripeCalls: { kind: string; input: unknown }[];
}

/** Builds an app on an in-memory Postgres (PGlite). `billing` turns on plan enforcement. */
export async function harness(opts: { billing?: boolean; db?: Db } = {}): Promise<Harness> {
  setPasswordCost(14);
  const config = loadConfig({
    NODE_ENV: 'test',
    APP_URL: ORIGIN,
    DATABASE_URL: 'pglite:memory',
    LOG_LEVEL: 'silent',
    // Each test client presents its own address, as browsers behind a proxy would.
    TRUST_PROXY: 'true',
    ...(opts.billing
      ? { STRIPE_SECRET_KEY: 'sk_test_x', STRIPE_WEBHOOK_SECRET: STRIPE.secret, STRIPE_PRICE_PRO: STRIPE.pro, STRIPE_PRICE_TEAM: STRIPE.team }
      : {}),
  });
  // TEST_DATABASE_URL=postgres://… runs the suite against a real PostgreSQL server instead of PGlite.
  const db = opts.db ?? (await connect(process.env.TEST_DATABASE_URL ?? config.DATABASE_URL));
  await migrate(db);
  const log = createLogger('silent');
  const mailer = new LogMailer(log);
  const stripeCalls: Harness['stripeCalls'] = [];
  const stripe: StripeClient | undefined = opts.billing
    ? {
        createCheckoutSession: async (input) => {
          stripeCalls.push({ kind: 'checkout', input });
          return { url: 'https://checkout.stripe.test/session' };
        },
        createPortalSession: async (input) => {
          stripeCalls.push({ kind: 'portal', input });
          return { url: 'https://billing.stripe.test/portal' };
        },
      }
    : undefined;
  return { app: createApp({ db, config, log, mailer, stripe }), db, mailer, stripeCalls };
}

let ipSeq = 1;

/** A browser-like client: keeps cookies and sends same-origin JSON requests. */
export class Client {
  private cookies = new Map<string, string>();
  private readonly ip = `10.${(ipSeq >> 16) & 255}.${(ipSeq >> 8) & 255}.${ipSeq++ & 255}`;
  constructor(private readonly app: Harness['app']) {}

  async request(method: string, path: string, body?: unknown, headers: Record<string, string> = {}) {
    const res = await this.app.request(path, {
      method,
      headers: {
        origin: ORIGIN,
        'x-forwarded-for': this.ip,
        ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
        ...(this.cookies.size ? { cookie: [...this.cookies].map(([k, v]) => `${k}=${v}`).join('; ') } : {}),
        ...headers,
      },
      body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body),
    });
    for (const sc of res.headers.getSetCookie()) {
      const [pair] = sc.split(';');
      const [k, v] = pair!.split('=');
      if (/max-age=0|expires=thu, 01 jan 1970/i.test(sc) || v === '') this.cookies.delete(k!);
      else this.cookies.set(k!, v!);
    }
    const text = await res.text();
    let json: any = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      json = null;
    }
    return { status: res.status, headers: res.headers, json, text };
  }

  get = (path: string) => this.request('GET', path);
  post = (path: string, body: unknown = {}) => this.request('POST', path, body);
  put = (path: string, body: unknown) => this.request('PUT', path, body);
  patch = (path: string, body: unknown) => this.request('PATCH', path, body);
  del = (path: string, body?: unknown) => this.request('DELETE', path, body);
}

let seq = 0;
/** Signs up a fresh user and returns a logged-in client. */
export async function signup(app: Harness['app'], extra: Record<string, unknown> = {}) {
  const client = new Client(app);
  const email = `user${++seq}-${Date.now()}@example.com`;
  const res = await client.post('/api/auth/signup', { email, password: 'correct horse battery', name: `User ${seq}`, ...extra });
  if (res.status !== 201) throw new Error(`signup failed: ${res.status} ${res.text}`);
  return { client, email: (extra.email as string) ?? email, password: 'correct horse battery' };
}
