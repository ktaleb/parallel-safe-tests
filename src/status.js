// `pst status` and `pst doctor`.

import fs from 'node:fs';
import os from 'node:os';
import { lockKey, NS, isAlive } from './locks.js';
import { REGISTRY_DB } from './names.js';
import { connect, withClient, appName, assertSafeTarget, detectPooler, poolerPortHint, serverMajor, hostsOf } from './pg.js';
import { allDatabaseRows, allHolders, allTemplateRows, getDatabaseRows, SCHEMA_VERSION } from './registry.js';
import { checkRedisShape, inspectRedis } from './redis.js';
import { templateKey } from './template.js';
import { prune } from './prune.js';
import { redact } from './redact.js';

async function registryExists(baseUrl) {
  return withClient(baseUrl, {}, async (c) => (await c.query('SELECT 1 FROM pg_database WHERE datname = $1', [REGISTRY_DB])).rowCount > 0);
}

async function lockHeld(c, kind, name) {
  const k = lockKey(kind, name);
  const r = await c.query(
    `SELECT 1 FROM pg_locks WHERE locktype = 'advisory' AND classid = $1::bigint::oid AND objid = $2::bigint::oid AND objsubid = 2 AND granted
       AND database = (SELECT oid FROM pg_database WHERE datname = current_database())`,
    [NS, k >>> 0],
  );
  return r.rowCount > 0;
}

export async function status({ top, cfg, identity }, { all = false } = {}) {
  const lines = [];
  const baseUrl = cfg.postgres.url;
  lines.push(`checkout   ${identity.path}`);
  lines.push(`name       ${identity.name}${identity.overridden ? ' (from PST_NAME)' : ''}`);
  if (!(await registryExists(baseUrl))) {
    lines.push('registry   none yet (no run has used this server)');
    return lines.join('\n');
  }
  const c = await connect(baseUrl, { db: REGISTRY_DB, application_name: appName(' status') });
  try {
    const major = await serverMajor(c);
    const { key } = templateKey({ root: top, migrations: cfg.postgres.migrations, migrate: cfg.postgres.migrate, serverMajor: major });
    const tpl = (await allTemplateRows(c)).find((t) => t.key === key);
    lines.push(`template   ${tpl ? `${tpl.db_name} (built ${new Date(tpl.built_at).toISOString()})` : 'not built for the current migrations yet (the next run builds it)'}`);
    const rows = await getDatabaseRows(c, identity.name);
    if (rows.length === 0) lines.push('databases  none yet (the next run clones them)');
    for (const r of rows) {
      lines.push(`database   ${r.db_name}  ${r.kind}  ${r.template_key === key || r.template_key === 'empty' ? 'current' : 'stale: re-cloned on the next run'}  last used ${new Date(r.last_used_at).toISOString()}`);
    }
    const holders = await allHolders(c);
    const mine = holders.find((h) => h.lock_name === `db:${identity.name}`);
    const held = await lockHeld(c, 'db', identity.name);
    lines.push(`held       ${held ? (mine ? `by pid ${mine.pid}@${mine.host} "${mine.command}" since ${new Date(mine.started_at).toISOString()}` : 'yes (holder unknown)') : 'no'}`);
    if (all) {
      lines.push('', 'all databases:');
      for (const r of await allDatabaseRows(c)) lines.push(`  ${r.db_name}  ${r.kind}  ${r.worktree_path}  last used ${new Date(r.last_used_at).toISOString()}`);
      lines.push('', 'templates:');
      for (const t of await allTemplateRows(c)) lines.push(`  ${t.db_name}  key ${t.key.slice(0, 16)}  last used ${new Date(t.last_used_at).toISOString()}`);
      lines.push('', 'holders:');
      for (const h of holders) lines.push(`  ${h.lock_name}  pid ${h.pid}@${h.host}${h.child_pid ? ` (command pid ${h.child_pid})` : ''}  "${h.command}"  since ${new Date(h.started_at).toISOString()}`);
    }
  } finally {
    await c.end().catch(() => {});
  }
  return redact(lines.join('\n'));
}

/**
 * Every check, each { id, level: 'ok'|'warn'|'fail', text, fix }.
 * docs/troubleshooting.md is written from these ids.
 */
export async function doctor({ top, cfg, identity }, env = process.env) {
  const out = [];
  const add = (id, level, text, fix) => out.push({ id, level, text: redact(text), fix });
  const baseUrl = cfg.postgres.url;
  add('identity', 'ok', `this checkout is ${identity.path} → ${identity.name}`);
  try {
    assertSafeTarget(baseUrl, cfg, env);
    if (cfg.redis) assertSafeTarget(cfg.redis.url, cfg, env);
    add('host', 'ok', `hosts allowed (${[...new Set([...hostsOf(baseUrl), ...(cfg.redis ? hostsOf(cfg.redis.url) : [])])].join(', ')})`);
  } catch (e) {
    add('host', 'fail', e.message, e.hint);
  }
  let c;
  try {
    c = await connect(baseUrl, { application_name: appName(' doctor') });
  } catch (e) {
    add('connect', 'fail', e.message, 'check postgres.url, and that the server is running');
    return out;
  }
  try {
    add('connect', 'ok', `connected to ${baseUrl}`);
    const major = await serverMajor(c);
    const ver = (await c.query('SHOW server_version')).rows[0].server_version;
    add('postgres-version', major >= 14 && major <= 17 ? 'ok' : 'warn', `Postgres ${ver}`, major < 14 ? 'pst is tested on Postgres 14 to 17; older servers lack DROP DATABASE … WITH (FORCE)' : major > 17 ? 'newer than pst is tested on; it will probably work' : undefined);
    const role = (await c.query('SELECT rolcreatedb, rolsuper FROM pg_roles WHERE rolname = current_user')).rows[0];
    add('createdb', role?.rolcreatedb || role?.rolsuper ? 'ok' : 'fail', role?.rolcreatedb || role?.rolsuper ? 'the role can create databases' : 'the role in postgres.url cannot create databases', 'ALTER ROLE <role> CREATEDB;');
  } finally {
    await c.end().catch(() => {});
  }
  try {
    const p = await detectPooler(baseUrl);
    const hint = poolerPortHint(baseUrl);
    if (p.pooled) add('pooler', 'fail', `postgres.url goes through a transaction-mode pooler: ${p.how}`, 'use the direct URL. A session advisory lock taken through a transaction pooler stays on a server connection that goes back to the pool after each statement, so it protects nothing.');
    else add('pooler', hint ? 'warn' : 'ok', hint ? `port ${hint} is a common pooler port, but the connection behaved like a direct one` : 'direct connection (no transaction pooler)', hint ? 'if this is a session-mode pooler, advisory locks work; nothing to do' : undefined);
  } catch (e) {
    add('pooler', 'warn', `could not test for a pooler: ${e.message}`);
  }
  if (await registryExists(baseUrl).catch(() => false)) {
    const r = await connect(baseUrl, { db: REGISTRY_DB, application_name: appName(' doctor') });
    try {
      const v = (await r.query('SELECT schema_version FROM pst_meta')).rows[0]?.schema_version;
      add('registry', v <= SCHEMA_VERSION ? 'ok' : 'fail', `registry schema ${v} (this pst: ${SCHEMA_VERSION})`, v > SCHEMA_VERSION ? 'upgrade parallel-safe-tests' : undefined);
      const plan = await prune(baseUrl, { apply: false });
      const n = plan.drops.filter((d) => !d.skipped).length;
      add('orphans', n ? 'warn' : 'ok', n ? `${n} database(s) whose worktree is gone, or templates nothing uses` : 'no orphans', n ? 'run `pst prune` to see them, `pst prune --apply` to drop them' : undefined);
      const stale = [];
      for (const h of await allHolders(r)) {
        const [kind, ...rest] = h.lock_name.split(':');
        const name = rest.join(':');
        const held = kind === 'db' ? await lockHeld(r, 'db', name) : true;
        const deadHere = h.host === os.hostname() && !isAlive(h.pid);
        if (!held || deadHere) stale.push(`${h.lock_name} (pid ${h.pid}@${h.host})`);
      }
      add('stale-holders', stale.length ? 'warn' : 'ok', stale.length ? `holder rows left by runs that ended without cleaning up: ${stale.join(', ')}` : 'no stale holders', stale.length ? 'harmless: the next run on that worktree overwrites them' : undefined);
      const sizes = await r.query(`SELECT count(*)::int AS n, coalesce(sum(pg_database_size(datname)), 0)::bigint AS bytes FROM pg_database WHERE datname LIKE 'pst\\_%'`);
      const bytes = Number(sizes.rows[0].bytes);
      let disk = `${sizes.rows[0].n} managed database(s), ${(bytes / 1e6).toFixed(1)} MB`;
      let level = 'ok';
      try {
        const dir = (await r.query('SHOW data_directory')).rows[0].data_directory;
        if (fs.existsSync(dir)) {
          const st = fs.statfsSync(dir);
          const free = st.bavail * st.bsize;
          disk += `; ${(free / 1e9).toFixed(1)} GB free on the data directory`;
          if (free < 2e9) level = 'warn';
        } else disk += '; free disk not readable from here (server is in a container or remote)';
      } catch {
        disk += '; free disk not readable (needs pg_read_all_settings)';
      }
      add('disk', level, disk, level === 'warn' ? 'free disk space, or run `pst prune --apply`' : undefined);
    } finally {
      await r.end().catch(() => {});
    }
  } else {
    add('registry', 'ok', 'no registry yet: the first `pst exec` creates it');
  }
  if (cfg.redis) {
    try {
      const info = await inspectRedis(cfg.redis.url);
      add('redis-version', 'ok', `Redis ${info.version}${info.cluster ? ' (cluster mode)' : ''}`);
      try {
        const blocks = checkRedisShape(info, cfg.redis);
        add('redis-databases', 'ok', `${info.databases} logical DBs: ${blocks.length} block(s) of ${cfg.redis.blockSize} (db ${cfg.redis.reserve.join(', ') || 'none'} reserved), so ${blocks.length} run(s) at once`);
      } catch (e) {
        add('redis-databases', 'fail', e.message, e.hint);
      }
    } catch (e) {
      add('redis-version', 'fail', e.message, 'check redis.url, or set "redis": false');
    }
  } else {
    add('redis', 'ok', 'Redis is off');
  }
  return out;
}
