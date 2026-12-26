import { z } from 'zod';

/**
 * Server configuration from environment variables, validated once at startup so a misconfigured
 * deployment fails immediately with a readable message instead of misbehaving later.
 */
const schema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    PORT: z.coerce.number().int().min(1).max(65535).default(8080),
    /** Public origin of the app, e.g. https://app.example.com — used for links, cookies and CSRF checks. */
    APP_URL: z.string().url().default('http://localhost:8080'),
    /** postgres://… for production; "pglite:<dir>" for a file-backed embedded Postgres; "pglite:memory" for tests. */
    DATABASE_URL: z.string().min(1).default('pglite:./data/pglite'),
    /** Trust X-Forwarded-For from a reverse proxy when resolving client IPs (rate limits, audit log). */
    TRUST_PROXY: z
      .enum(['true', 'false'])
      .default('false')
      .transform((v) => v === 'true'),
    LOG_LEVEL: z.enum(['debug', 'info', 'warn', 'error', 'silent']).default('info'),
    SESSION_TTL_DAYS: z.coerce.number().int().min(1).max(90).default(30),
    /** scrypt work factor as log2(N); 17 is the OWASP minimum. Lower values are for tests only. */
    PASSWORD_HASH_COST: z.coerce.number().int().min(14).max(20).default(17),
    /** Where the built SPA lives. */
    STATIC_DIR: z.string().default('dist/web'),

    MAIL_DRIVER: z.enum(['log', 'resend']).default('log'),
    MAIL_FROM: z.string().default('Multicloud Architect <no-reply@localhost>'),
    RESEND_API_KEY: z.string().optional(),

    /** Billing is enabled only when these are set; otherwise every workspace gets all features (self-hosted mode). */
    STRIPE_SECRET_KEY: z.string().optional(),
    STRIPE_WEBHOOK_SECRET: z.string().optional(),
    STRIPE_PRICE_PRO: z.string().optional(),
    STRIPE_PRICE_TEAM: z.string().optional(),
  })
  .superRefine((env, ctx) => {
    if (env.MAIL_DRIVER === 'resend' && !env.RESEND_API_KEY) {
      ctx.addIssue({ code: 'custom', path: ['RESEND_API_KEY'], message: 'required when MAIL_DRIVER=resend' });
    }
    const stripe = [env.STRIPE_SECRET_KEY, env.STRIPE_WEBHOOK_SECRET, env.STRIPE_PRICE_PRO, env.STRIPE_PRICE_TEAM];
    if (stripe.some(Boolean) && !stripe.every(Boolean)) {
      ctx.addIssue({
        code: 'custom',
        path: ['STRIPE_SECRET_KEY'],
        message: 'set all of STRIPE_SECRET_KEY, STRIPE_WEBHOOK_SECRET, STRIPE_PRICE_PRO and STRIPE_PRICE_TEAM, or none',
      });
    }
    if (env.NODE_ENV === 'production') {
      if (!env.APP_URL.startsWith('https://')) {
        ctx.addIssue({ code: 'custom', path: ['APP_URL'], message: 'must be https:// in production' });
      }
      if (env.MAIL_DRIVER === 'log') {
        ctx.addIssue({ code: 'custom', path: ['MAIL_DRIVER'], message: 'configure a real mail driver in production (password resets and invitations)' });
      }
    }
  });

export type Config = z.output<typeof schema> & { billingEnabled: boolean; secureCookies: boolean; origin: string };

export function loadConfig(env: Record<string, string | undefined> = process.env): Config {
  const parsed = schema.safeParse(env);
  if (!parsed.success) {
    const lines = parsed.error.issues.map((i) => `  - ${i.path.join('.') || '(env)'}: ${i.message}`).join('\n');
    throw new Error(`Invalid configuration:\n${lines}`);
  }
  const c = parsed.data;
  return {
    ...c,
    billingEnabled: Boolean(c.STRIPE_SECRET_KEY),
    secureCookies: c.APP_URL.startsWith('https://'),
    origin: new URL(c.APP_URL).origin,
  };
}
