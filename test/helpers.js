// Shared by the integration tests and the collision proof: scratch git repos
// with worktrees, a way to run the CLI, and admin access to the LAB servers
// (test/lab/compose.yml) only.

import { spawn, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';

const here = path.dirname(fileURLToPath(import.meta.url));
export const ROOT = path.resolve(here, '..');
export const PST = path.join(ROOT, 'bin', 'pst.js');
export const FIXTURE = path.join(here, 'fixture');

export const PG_PORT = Number(process.env.PST_TEST_PG_PORT ?? 55417);
export const PG_URL = process.env.PST_TEST_PG_URL ?? `postgresql://pst:pstpw@127.0.0.1:${PG_PORT}/postgres`;
export const REDIS_URL = process.env.PST_TEST_REDIS_URL ?? 'redis://127.0.0.1:56379';
export const BOUNCER_URL = process.env.PST_TEST_BOUNCER_URL ?? 'postgresql://pst:pstpw@127.0.0.1:56432/postgres';
/** CI machines without Redis or PgBouncer set these to `skip`. */
export const HAS_REDIS = REDIS_URL !== 'skip';
export const HAS_BOUNCER = BOUNCER_URL !== 'skip';

const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

export function baseConfig(over = {}) {
  return {
    postgres: { url: PG_URL, migrate: 'node migrate.cjs', migrations: ['migrations/**'], ...(over.postgres ?? {}) },
    redis: over.redis === undefined ? (HAS_REDIS ? { url: REDIS_URL } : false) : over.redis,
    waitTimeoutSeconds: over.waitTimeoutSeconds ?? 120,
    ...(over.env ? { env: over.env } : {}),
  };
}

/** A scratch repo with the fixture app, its config committed, and `n` extra worktrees. */
export function makeRepo({ worktrees = 0, config = baseConfig(), name = 'app' } = {}) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'pst-it-'));
  const main = path.join(base, name);
  fs.cpSync(FIXTURE, main, { recursive: true });
  fs.writeFileSync(path.join(main, 'pst.config.json'), JSON.stringify(config, null, 2));
  git(main, 'init', '-q', '-b', 'main');
  git(main, '-c', 'user.name=t', '-c', 'user.email=t@t', 'add', '.');
  git(main, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'init');
  const trees = [main];
  for (let i = 1; i <= worktrees; i++) {
    const p = path.join(base, `wt${i}`);
    git(main, 'worktree', 'add', '-q', '-b', `b${i}`, p);
    trees.push(p);
  }
  // On Windows a folder that was the working directory of a process killed a
  // moment ago can stay undeletable (EPERM) for a while after every process
  // is gone (seen for >15 s, with no process of ours left). Removal is
  // retried for 5 s, then left to the OS temp cleaner with a warning: a
  // leftover temp folder is not a finding about pst.
  return { base, main, trees, cleanup: async () => {
    for (let i = 0; ; i++) {
      try { fs.rmSync(base, { recursive: true, force: true }); return; } catch (e) {
        if (i >= 10) { process.stderr.write(`warning: could not remove ${base} (${e.code}); left for the OS\n`); return; }
        await sleep(500);
      }
    }
  } };
}

export function testEnv(extra = {}) {
  const env = { ...process.env, NODE_PATH: path.join(ROOT, 'node_modules'), ...extra };
  for (const k of ['CI', 'PST_ACTIVE', 'PST', 'PST_NAME', 'PST_POSTGRES_URL', 'PST_REDIS_URL', 'PST_WAIT_TIMEOUT', 'GITHUB_ACTIONS']) {
    if (!(k in extra)) delete env[k];
  }
  return env;
}

/** Run a command; resolve { code, signal, stdout, stderr, child }. */
export function run(cmd, args, { cwd, env = testEnv(), onSpawn } = {}) {
  return new Promise((resolve) => {
    const child = spawn(cmd, args, { cwd, env, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d) => { stdout += d; });
    child.stderr.on('data', (d) => { stderr += d; });
    onSpawn?.(child);
    child.on('close', (code, signal) => resolve({ code, signal, stdout, stderr, child }));
  });
}

export const pst = (cwd, args, opts = {}) => run(process.execPath, [PST, ...args], { cwd, ...opts });

/** Admin client on the lab server. Refuses anything that is not a lab port. */
export async function admin(url = PG_URL) {
  const port = Number(new URL(url).port);
  if (!(port >= 55414 && port <= 55417) && !process.env.PST_TEST_PG_URL) throw new Error(`refusing to administer ${url}: not a lab server`);
  const c = new pg.Client({ connectionString: url });
  c.on('error', () => {});
  await c.connect();
  return c;
}

/** Drop every pst_ database on the LAB server, so each test file starts clean. */
export async function resetLab(url = PG_URL) {
  const c = await admin(url);
  try {
    const dbs = (await c.query(`SELECT datname, datistemplate FROM pg_database WHERE datname LIKE 'pst\_%' OR datname LIKE 'lookalike%'`)).rows;
    for (const d of dbs) {
      if (d.datistemplate) await c.query(`ALTER DATABASE "${d.datname}" WITH IS_TEMPLATE false`);
      await c.query(`DROP DATABASE IF EXISTS "${d.datname}" WITH (FORCE)`);
    }
  } finally {
    await c.end();
  }
}

export async function listDbs(url = PG_URL) {
  const c = await admin(url);
  try {
    return (await c.query(`SELECT datname FROM pg_database WHERE datname LIKE 'pst\_%' ORDER BY 1`)).rows.map((r) => r.datname);
  } finally { await c.end(); }
}

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export const suite = ['node', 'suite.cjs'];

/** Poll `fn` until it returns a truthy value, or throw after `ms`. */
export async function waitFor(fn, ms = 20_000, what = 'condition') {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await sleep(200);
  }
}

/** The registry's holder row for a lock, or null. */
export async function holder(lockName, url = PG_URL) {
  let c;
  try { c = await admin(url.replace(/\/postgres$/, '/pst_registry')); } catch { return null; }
  try {
    return (await c.query('SELECT * FROM pst_holders WHERE lock_name = $1', [lockName])).rows[0] ?? null;
  } catch { return null; } finally { await c.end(); }
}

export const isAlive = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };

/** The worktree name pst gives a checkout (via `pst status`). */
export async function nameOf(cwd) {
  const r = await pst(cwd, ['status']);
  return r.stdout.match(/^name\s+(\S+)/m)[1];
}
