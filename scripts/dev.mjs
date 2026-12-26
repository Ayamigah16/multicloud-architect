// Runs the API (with reload) and the Vite dev server together, with prefixed output.
// No external services needed: the API uses an embedded Postgres (PGlite) in ./data/dev.
import { spawn } from 'node:child_process';

const env = {
  ...process.env,
  PORT: '8787',
  APP_URL: 'http://localhost:5173',
  DATABASE_URL: process.env.DATABASE_URL ?? 'pglite:./data/dev',
  LOG_LEVEL: process.env.LOG_LEVEL ?? 'info',
};

const procs = [
  { name: 'api', color: 36, cmd: ['npx', 'tsx', 'watch', 'src/server/main.ts'] },
  { name: 'web', color: 35, cmd: ['npx', 'vite'] },
].map(({ name, color, cmd }) => {
  const child = spawn(cmd[0], cmd.slice(1), { env, stdio: ['inherit', 'pipe', 'pipe'] });
  const prefix = `\x1b[${color}m${name.padEnd(3)}\x1b[0m │ `;
  const pipe = (stream) => stream.on('data', (d) => process.stdout.write(d.toString().replace(/^(?=.)/gm, prefix)));
  pipe(child.stdout);
  pipe(child.stderr);
  child.on('exit', (code) => {
    process.stdout.write(`${prefix}exited with code ${code}\n`);
    shutdown(code ?? 0);
  });
  return child;
});

let stopping = false;
function shutdown(code) {
  if (stopping) return;
  stopping = true;
  for (const p of procs) p.kill('SIGTERM');
  setTimeout(() => process.exit(code), 300);
}
process.on('SIGINT', () => shutdown(0));
process.on('SIGTERM', () => shutdown(0));
console.log('\n  App:  http://localhost:5173\n  API:  http://localhost:8787/healthz\n  Emails (password resets, invitations) are printed in the api log.\n');
