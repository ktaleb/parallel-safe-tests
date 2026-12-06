// `pst exec -- <command>`: resolve this checkout, lock it, make its databases
// and template exist, lease a Redis block, export the env, run the command,
// hold everything until it exits, and exit with its code.

import os from 'node:os';
import { loadConfig, renderTemplate } from './config.js';
import { gitToplevel, resolveIdentity } from './identity.js';
import { acquire, isAlive } from './locks.js';
import { suffixBudget } from './names.js';
import { assertSafeTarget, detectPooler, serverMajor, withDb } from './pg.js';
import { ensureWorktreeDatabases } from './provision.js';
import { leaseRedisBlock, redisUrlFor } from './redis.js';
import { clearHolder, ensureRegistry, getHolder, setHolder, setHolderChild } from './registry.js';
import { ensureTemplate, makeBuildEnv, templateKey } from './template.js';
import { PstError, log, redact, warn } from './redact.js';
import { exitCodeOf, forwardSignals, killTree, spawnCommand, startWatchdog, waitForExit } from './child.js';

export const EXIT_LOCK_LOST = 75;

const truthy = (v) => v !== undefined && v !== '' && v !== '0' && v !== 'false';

async function runPlain(argv, env) {
  const child = spawnCommand(argv, env);
  const stop = forwardSignals(child);
  const r = await waitForExit(child);
  stop();
  if (r.error) warn(`could not start ${argv[0]}: ${r.error.message}`);
  return exitCodeOf(r.code, r.signal);
}

/** Load config + identity, deciding whether pst manages this run at all. */
export function prepare({ cwd, env }) {
  const top = gitToplevel(cwd);
  const cfg = loadConfig(top, env);
  const budget = suffixBudget({ perWorker: cfg.postgres.perWorker, extras: Object.keys(cfg.postgres.extras) });
  const identity = resolveIdentity({ cwd, env, budget });
  return { top, cfg, identity };
}

/** The env the command gets. */
export function commandEnv({ cfg, identity, redisLease, env }) {
  const pgUrl = (db) => withDb(cfg.postgres.url, db);
  const extras = Object.fromEntries(Object.keys(cfg.postgres.extras).map((e) => [e, `${identity.name}_${e}`]));
  const render = (db, redisDb) => {
    const out = {};
    for (const [k, t] of Object.entries(cfg.env)) {
      out[k] = renderTemplate(t, { pgUrl, db, extras, redisUrl: redisDb === undefined ? '' : redisUrlFor(cfg.redis.url, redisDb), redisDb: redisDb ?? '' });
    }
    return out;
  };
  const dbs = redisLease?.dbs;
  const out = { ...env, ...render(identity.name, dbs?.[0]) };
  out.PST_ACTIVE = '1';
  out.PST_NAME = identity.name;
  out.PST_DATABASE = identity.name;
  if (dbs) out.PST_REDIS_DBS = dbs.join(',');
  if (cfg.postgres.perWorker > 0) {
    const workers = {};
    for (let n = 1; n <= cfg.postgres.perWorker; n++) workers[n] = render(`${identity.name}_w${n}`, dbs?.[n - 1]);
    out.PST_WORKER_ENV = JSON.stringify(workers);
    out.PST_WORKERS = String(cfg.postgres.perWorker);
  }
  return out;
}

export async function exec(argv, { cwd = process.cwd(), env = process.env } = {}) {
  if (argv.length === 0) throw new PstError('nothing to run: use `pst exec -- <command>`', { code: 'USAGE', exitCode: 2 });

  // Already inside a pst run (a script that calls pst again): the outer run
  // holds this worktree, so taking it again would wait for ourselves.
  if (env.PST_ACTIVE === '1') return runPlain(argv, env);
  if (env.PST === 'off') return runPlain(argv, env);

  const { top, cfg, identity } = prepare({ cwd, env });
  if (truthy(env.CI) && cfg.ci !== 'manage' && env.PST_IN_CI !== 'manage') return runPlain(argv, env);

  const baseUrl = cfg.postgres.url;
  assertSafeTarget(baseUrl, cfg, env);
  if (cfg.redis) assertSafeTarget(cfg.redis.url, cfg, env);
  const pooler = await detectPooler(baseUrl);
  if (pooler.pooled) {
    throw new PstError(`postgres.url goes through a transaction-mode connection pooler (${pooler.how}); advisory locks do not work there`, {
      code: 'POOLED_URL', hint: 'point postgres.url at the server directly (the "direct" URL, not the pooled one); see `pst doctor`',
    });
  }
  const timeoutSec = cfg.waitTimeoutSeconds;
  await ensureRegistry(baseUrl, { timeoutSec });

  const lockName = `db:${identity.name}`;
  const me = { pid: process.pid, host: os.hostname(), command: redact(argv.join(' ')) };
  let lostReason = null;
  const wt = await acquire(baseUrl, {
    kind: 'db', name: identity.name, what: `this worktree's databases (${identity.name})`, timeoutSec,
    // A pst killed with SIGKILL released its lock but may have left its command
    // running. Wait for that command as if the lock were still held.
    extraWait: async (client) => {
      const h = await getHolder(client, lockName).catch(() => null);
      if (h && h.host === me.host && h.child_pid && h.pid !== me.pid && !isAlive(h.pid) && isAlive(h.child_pid)) {
        return `the command of a pst that was killed (pst pid ${h.pid}): pid ${h.child_pid} "${h.command}" is still running`;
      }
      return null;
    },
    onError: () => {},
  });
  const releases = [];
  let watchdog = null;
  try {
    const c = wt.client;
    await setHolder(c, lockName, me);
    releases.push(() => clearHolder(c, lockName, me.pid).catch(() => {}));

    const major = await serverMajor(c);
    const { key } = templateKey({ root: top, migrations: cfg.postgres.migrations, migrate: cfg.postgres.migrate, serverMajor: major });
    const template = await ensureTemplate({ baseUrl, key, cfg, root: top, timeoutSec, buildEnv: makeBuildEnv(cfg) });
    const res = await ensureWorktreeDatabases(c, { identity, key, template, cfg, serverMajor: major });
    if (res.created.length) log(`cloned ${res.created.join(', ')} from ${template}`);

    let lease = null;
    if (cfg.redis) {
      lease = await leaseRedisBlock({ baseUrl, redis: cfg.redis, timeoutSec });
      releases.unshift(() => lease.lock.release());
      await setHolder(c, `redis:${identity.name}`, me);
      releases.unshift(() => clearHolder(c, `redis:${identity.name}`, me.pid).catch(() => {}));
    }

    const childEnv = commandEnv({ cfg, identity, redisLease: lease, env });
    const child = spawnCommand(argv, childEnv);
    const stopForward = forwardSignals(child);
    if (child.pid) {
      await setHolderChild(c, lockName, me.pid, child.pid).catch(() => {});
      // PST_TEST_NO_WATCHDOG exists only so the tests can prove the second
      // layer (a later run waits for an orphaned command) on its own.
      if (env.PST_TEST_NO_WATCHDOG !== '1') watchdog = startWatchdog(process.pid, child.pid);
    }

    // If a lock's connection drops, this run is no longer protected: stop the command.
    const onLost = (what) => (err) => {
      if (lostReason || child.exitCode !== null) return;
      lostReason = `lost the connection holding ${what} (${err?.message ?? 'ended'}); stopping the command`;
      warn(lostReason);
      if (child.pid) killTree(child.pid, 'SIGTERM');
      setTimeout(() => { if (child.exitCode === null && child.pid) killTree(child.pid, 'SIGKILL'); }, 10_000).unref();
    };
    wt.lost.then(onLost(`this worktree's lock`));
    lease?.lock.lost.then(onLost('the Redis block lease'));

    const r = await waitForExit(child);
    stopForward();
    if (r.error) warn(`could not start ${argv[0]}: ${r.error.message}`);
    return lostReason ? EXIT_LOCK_LOST : exitCodeOf(r.code, r.signal);
  } finally {
    if (watchdog?.pid) { try { process.kill(watchdog.pid); } catch {} }
    for (const f of releases) await f();
    await wt.release();
  }
}

