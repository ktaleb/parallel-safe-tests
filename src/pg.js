// Connections, and the checks made before pst touches a server at all.

import os from 'node:os';
import pg from 'pg';
import { PstError } from './redact.js';

/** The URL with its database swapped. */
export function withDb(url, db) {
  const u = new URL(url);
  u.pathname = `/${encodeURIComponent(db)}`;
  return u.toString();
}

/** The database a URL names (the base database). */
export function dbOf(url) {
  return decodeURIComponent(new URL(url).pathname.replace(/^\//, '')) || 'postgres';
}

/** Hosts a URL points at: its host, or a ?host= override (unix sockets). */
export function hostsOf(url) {
  const u = new URL(url);
  const q = u.searchParams.get('host');
  if (q) return q.split(',');
  return [u.hostname.replace(/^\[|\]$/g, '') || 'localhost'];
}

/**
 * Refuse production, and any host outside the allowlist. A unix socket path
 * (starts with /) is local by definition.
 */
export function assertSafeTarget(url, cfg, env = process.env) {
  if (env.NODE_ENV === 'production') {
    throw new PstError('refusing to run with NODE_ENV=production', { code: 'PRODUCTION' });
  }
  for (const h of hostsOf(url)) {
    if (h.startsWith('/')) continue;
    if (!cfg.allowHosts.includes(h)) {
      throw new PstError(`refusing host "${h}": it is not in allowHosts (${cfg.allowHosts.join(', ')})`, {
        code: 'HOST_NOT_ALLOWED',
        hint: `if "${h}" is a local or disposable server, add it to "allowHosts" in pst.config.json`,
      });
    }
  }
}

/**
 * `pst <pid> <kind>@<host>`, at most 63 bytes (Postgres cuts longer ones).
 * The kind comes before the host, so a long hostname (macOS runners have
 * them) is what gets cut, never the kind that tells two connections apart.
 */
export function appName(suffix = '', { pid = process.pid, host = os.hostname() } = {}) {
  return `pst ${pid}${suffix}@${host}`.slice(0, 63);
}

/** A connected client that never throws an unhandled 'error' event. */
export async function connect(url, { db, application_name = appName(), onError } = {}) {
  const c = new pg.Client({
    connectionString: db ? withDb(url, db) : url,
    application_name,
    keepAlive: true,
    keepAliveInitialDelayMillis: 10_000,
    connectionTimeoutMillis: 15_000,
  });
  c.on('error', (err) => onError?.(err));
  try {
    await c.connect();
  } catch (err) {
    throw new PstError(`cannot connect to ${db ? withDb(url, db) : url}: ${err.message}`, { code: 'CONNECT' });
  }
  return c;
}

export async function withClient(url, opts, fn) {
  const c = await connect(url, opts);
  try { return await fn(c); } finally { await c.end().catch(() => {}); }
}

export async function serverMajor(client) {
  const n = Number((await client.query('SHOW server_version_num')).rows[0].server_version_num);
  return Math.floor(n / 10000);
}

/**
 * Is this URL a transaction-mode pooler? A session advisory lock taken
 * through one belongs to a server connection that goes back to the pool after
 * each statement, so it protects nothing.
 *
 * Proof, not a guess: a direct backend's pid is never another session's pid.
 * Through a transaction pooler, the backend our statement ran on is handed to
 * the next client (PgBouncer reuses the most recent first), or our next
 * statement runs on another backend. Either is reported as pooled. A session-
 * mode pooler keeps one backend per client and passes, which is right: locks
 * work there.
 */
export async function detectPooler(url) {
  const a = await connect(url, { application_name: appName(' probe') });
  const others = [];
  try {
    const p1 = (await a.query('SELECT pg_backend_pid() AS p')).rows[0].p;
    for (let i = 0; i < 3; i++) {
      const b = await connect(url, { application_name: appName(' probe') });
      others.push(b);
      await b.query('BEGIN');
      if ((await b.query('SELECT pg_backend_pid() AS p')).rows[0].p === p1) {
        return { pooled: true, how: 'another session was given our server connection' };
      }
    }
    const p2 = (await a.query('SELECT pg_backend_pid() AS p')).rows[0].p;
    if (p2 !== p1) return { pooled: true, how: 'our next statement ran on a different server connection' };
    return { pooled: false };
  } finally {
    for (const b of others) await b.end().catch(() => {});
    await a.end().catch(() => {});
  }
}

export function poolerPortHint(url) {
  const port = new URL(url).port;
  return port === '6432' || port === '6543' ? port : null;
}
