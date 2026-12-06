// pst.config.json, at the checkout's toplevel, plus env overrides. JSON so
// reading it needs no dependency.

import fs from 'node:fs';
import path from 'node:path';
import { PstError } from './redact.js';

export const CONFIG_FILE = 'pst.config.json';

export const MIGRATION_PRESETS = {
  prisma: { migrate: 'npx prisma migrate deploy', migrations: ['prisma/schema.prisma', 'prisma/migrations/**'] },
  drizzle: { migrate: 'npx drizzle-kit migrate', migrations: ['drizzle/**'] },
  knex: { migrate: 'npx knex migrate:latest', migrations: ['migrations/**'] },
};

const DEFAULTS = {
  waitTimeoutSeconds: 1800,
  allowHosts: ['localhost', '127.0.0.1', '::1'],
  ci: 'pass-through',
};

const EXTRA_RE = /^[a-z][a-z0-9]{0,15}$/;

/**
 * Load and validate the config. `env` supplies overrides:
 * PST_POSTGRES_URL, PST_REDIS_URL (`off` disables Redis), PST_WAIT_TIMEOUT.
 */
export function loadConfig(root, env = process.env) {
  const file = path.join(root, CONFIG_FILE);
  let raw;
  try {
    raw = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (err) {
    if (err.code === 'ENOENT') {
      throw new PstError(`no ${CONFIG_FILE} in ${root}`, { code: 'NO_CONFIG', hint: 'run `npx parallel-safe-tests init` to create one' });
    }
    throw new PstError(`${CONFIG_FILE} is not valid JSON: ${err.message}`, { code: 'BAD_CONFIG' });
  }
  const fileEnv = readEnvFiles(root, raw.envFiles ?? []);
  return normalizeConfig(raw, env, fileEnv);
}

/** KEY=VALUE lines of the listed files, used for ${VAR} expansion only (never exported). */
export function readEnvFiles(root, files) {
  const out = {};
  for (const f of files) {
    let text;
    try { text = fs.readFileSync(path.join(root, f), 'utf8'); } catch { continue; }
    for (const line of text.split(/\r?\n/)) {
      const m = line.match(/^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/);
      if (!m || m[1] in out) continue;
      out[m[1]] = m[2].replace(/^(['"])(.*)\1$/, '$2');
    }
  }
  return out;
}

/** Replace ${NAME} from the environment first, then the env files. */
export function expandVars(str, env, fileEnv, bad) {
  return str.replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g, (_, k) => {
    const v = env[k] ?? fileEnv[k];
    if (v === undefined || v === '') bad(`\${${k}} is not set (looked in the environment and in envFiles)`);
    return v;
  });
}

export function normalizeConfig(raw, env = {}, fileEnv = {}) {
  const bad = (m) => { throw new PstError(`${CONFIG_FILE}: ${m}`, { code: 'BAD_CONFIG' }); };
  const pg = { ...(raw.postgres ?? {}) };
  if (pg.preset) {
    const p = MIGRATION_PRESETS[pg.preset];
    if (!p) bad(`postgres.preset must be one of ${Object.keys(MIGRATION_PRESETS).join(', ')}`);
    pg.migrate ??= p.migrate;
    pg.migrations ??= p.migrations;
  }
  pg.url = env.PST_POSTGRES_URL || pg.url;
  if (!pg.url) bad('postgres.url is required (a direct URL to a role with CREATEDB)');
  pg.url = expandVars(pg.url, env, fileEnv, bad);
  try { new URL(pg.url); } catch { bad('postgres.url is not a URL'); }
  if (!pg.migrate || typeof pg.migrate !== 'string') bad('postgres.migrate is required (the command that migrates an empty database)');
  if (!Array.isArray(pg.migrations) || pg.migrations.length === 0) bad('postgres.migrations is required (globs of the files that define the schema)');
  pg.perWorker = pg.perWorker ?? 0;
  if (!Number.isInteger(pg.perWorker) || pg.perWorker < 0 || pg.perWorker > 64) bad('postgres.perWorker must be an integer 0..64');
  pg.extras = pg.extras ?? {};
  for (const [k, v] of Object.entries(pg.extras)) {
    if (!EXTRA_RE.test(k)) bad(`postgres.extras key "${k}" must match ${EXTRA_RE}`);
    if (v !== 'empty' && v !== 'template') bad(`postgres.extras.${k} must be "empty" or "template"`);
  }
  pg.templateBase = pg.templateBase ?? 'template1';
  if (pg.templateBase !== 'template0' && pg.templateBase !== 'template1') bad('postgres.templateBase must be template0 or template1');
  if (pg.cloneStrategy !== undefined && !['WAL_LOG', 'FILE_COPY'].includes(String(pg.cloneStrategy).toUpperCase())) bad('postgres.cloneStrategy must be WAL_LOG or FILE_COPY');

  let redis = raw.redis === false || raw.redis == null ? null : { ...raw.redis };
  if (env.PST_REDIS_URL === 'off') redis = null;
  else if (env.PST_REDIS_URL) redis = { ...(redis ?? {}), url: env.PST_REDIS_URL };
  if (redis) {
    if (!redis.url) bad('redis.url is required, or set "redis": false');
    redis.url = expandVars(redis.url, env, fileEnv, bad);
    try {
      const u = new URL(redis.url);
      u.pathname = ''; // the db index is pst's to choose
      redis.url = u.toString().replace(/\/$/, '');
    } catch { bad('redis.url is not a URL'); }
    redis.blockSize = redis.blockSize ?? Math.max(1, pg.perWorker || 1);
    if (!Number.isInteger(redis.blockSize) || redis.blockSize < 1) bad('redis.blockSize must be a positive integer');
    redis.reserve = redis.reserve ?? [0];
    if (pg.perWorker > redis.blockSize) bad(`postgres.perWorker (${pg.perWorker}) is larger than redis.blockSize (${redis.blockSize}): each worker needs its own Redis DB`);
  }

  const env_ = raw.env ?? (redis ? { DATABASE_URL: '{pg.url}', REDIS_URL: '{redis.url}' } : { DATABASE_URL: '{pg.url}' });
  for (const [k, v] of Object.entries(env_)) {
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(k)) bad(`env key "${k}" is not a valid variable name`);
    if (typeof v !== 'string') bad(`env.${k} must be a string template`);
    checkTemplate(v, pg, redis, bad, k);
  }
  const waitTimeoutSeconds = env.PST_WAIT_TIMEOUT !== undefined && env.PST_WAIT_TIMEOUT !== ''
    ? Number(env.PST_WAIT_TIMEOUT) : raw.waitTimeoutSeconds ?? DEFAULTS.waitTimeoutSeconds;
  if (!Number.isFinite(waitTimeoutSeconds) || waitTimeoutSeconds < 0) bad('waitTimeoutSeconds must be a number >= 0');
  const ci = raw.ci ?? DEFAULTS.ci;
  if (ci !== 'pass-through' && ci !== 'manage') bad('ci must be "pass-through" or "manage"');
  return {
    postgres: pg,
    redis,
    env: env_,
    waitTimeoutSeconds,
    allowHosts: raw.allowHosts ?? DEFAULTS.allowHosts,
    ci,
  };
}

const PLACEHOLDER = /\{(pg\.url|pg\.db|redis\.url|redis\.db)(?::([a-z0-9]+))?\}/g;

function checkTemplate(t, pg, redis, bad, key) {
  for (const m of t.matchAll(PLACEHOLDER)) {
    if (m[1].startsWith('redis') && !redis) bad(`env.${key} uses {${m[1]}} but Redis is off`);
    if (m[2] && (m[1].startsWith('redis') || !pg.extras[m[2]])) bad(`env.${key}: {${m[1]}:${m[2]}} names no postgres.extras entry`);
  }
  const rest = t.replace(PLACEHOLDER, '');
  if (/\{(pg|redis)\.[^}]*\}/.test(rest)) bad(`env.${key} has an unknown placeholder; use {pg.url}, {pg.db}, {pg.url:<extra>}, {redis.url}, {redis.db}`);
}

/**
 * Fill a template. `values` = { pgUrl(db), db, extras: {name: db}, redisUrl, redisDb }.
 */
export function renderTemplate(t, values) {
  return t.replace(PLACEHOLDER, (_, what, extra) => {
    const db = extra ? values.extras[extra] : values.db;
    switch (what) {
      case 'pg.url': return values.pgUrl(db);
      case 'pg.db': return db;
      case 'redis.url': return values.redisUrl;
      case 'redis.db': return String(values.redisDb);
      default: return '';
    }
  });
}

/** Expand the migration globs to sorted relative POSIX paths. No dependency. */
export function expandGlobs(root, globs) {
  const out = new Set();
  for (const g of globs) {
    const parts = g.replace(/\\/g, '/').split('/');
    const firstWild = parts.findIndex((p) => /[*?[]/.test(p));
    const staticPart = firstWild === -1 ? parts.join('/') : parts.slice(0, firstWild).join('/');
    const re = globToRegExp(g.replace(/\\/g, '/'));
    const start = path.join(root, staticPart);
    walk(start, (abs) => {
      const rel = path.relative(root, abs).split(path.sep).join('/');
      if (re.test(rel)) out.add(rel);
    });
  }
  return [...out].sort();
}

function walk(p, onFile) {
  let st;
  try { st = fs.statSync(p); } catch { return; }
  if (st.isFile()) return onFile(p);
  if (!st.isDirectory()) return;
  for (const e of fs.readdirSync(p).sort()) {
    if (e === 'node_modules' || e === '.git') continue;
    walk(path.join(p, e), onFile);
  }
}

export function globToRegExp(g) {
  let re = '';
  for (let i = 0; i < g.length; i++) {
    const c = g[i];
    if (c === '*') {
      if (g[i + 1] === '*') {
        i++;
        if (g[i + 1] === '/') { i++; re += '(?:.*/)?'; } else re += '.*';
      } else re += '[^/]*';
    } else if (c === '?') re += '[^/]';
    else re += c.replace(/[.+^${}()|[\]\\]/g, '\\$&');
  }
  return new RegExp(`^${re}$`);
}
