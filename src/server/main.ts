/** Server entry point: load config, connect and migrate the database, serve, shut down gracefully. */
import { serve } from '@hono/node-server';
import { createApp } from './app';
import { loadConfig } from './config';
import { connect, migrate } from './db';
import { createLogger } from './logger';
import { createMailer } from './mailer';
import { setPasswordCost } from './security';
import { mountStatic } from './static';
import { createStripeClient } from './stripe';

async function main() {
  const config = loadConfig();
  const log = createLogger(config.LOG_LEVEL);
  setPasswordCost(config.PASSWORD_HASH_COST);
  const db = await connect(config.DATABASE_URL);
  const applied = await migrate(db);
  log.info('db.ready', { kind: db.kind, migrationsApplied: applied });

  const app = createApp({
    db,
    config,
    log,
    mailer: createMailer(config, log),
    stripe: config.STRIPE_SECRET_KEY ? createStripeClient(config.STRIPE_SECRET_KEY) : undefined,
  });
  if (!mountStatic(app, config.STATIC_DIR)) log.warn('static.missing', { dir: config.STATIC_DIR, hint: 'run npm run build:web' });

  const server = serve({ fetch: app.fetch, port: config.PORT }, (info) =>
    log.info('server.listening', { port: info.port, url: config.APP_URL, billing: config.billingEnabled, mail: config.MAIL_DRIVER }),
  );

  let closing = false;
  const shutdown = (signal: string) => {
    if (closing) return;
    closing = true;
    log.info('server.shutdown', { signal });
    server.close(async () => {
      await db.close();
      process.exit(0);
    });
    // Force exit if connections do not drain in time.
    setTimeout(() => process.exit(1), 10_000).unref();
  };
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
}

main().catch((err: Error) => {
  process.stderr.write(`${err.message}\n`);
  process.exit(1);
});
