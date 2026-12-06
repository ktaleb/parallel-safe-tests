// Postgres session-level advisory locks, each on its own connection to the
// registry database (advisory locks are per database, so every pst process
// must lock in the same one). The two-integer form, with a fixed pst
// namespace, never meets an app's one-bigint advisory locks. A crash ends the
// connection, and the lock with it.

import os from 'node:os';
import { createHash } from 'node:crypto';
import { connect, appName } from './pg.js';
import { REGISTRY_DB } from './names.js';
import { PstError, log } from './redact.js';

export const NS = 0x70737401; // "pst" + 1, a positive int4
const POLL_MS = 500;
const REPORT_EVERY_MS = 30_000;
const HEARTBEAT_MS = 5_000;

/** The int4 key of a lock: first 32 bits of sha256("<kind>:<name>"). */
export function lockKey(kind, name) {
  return createHash('sha256').update(`${kind}:${name}`).digest().readInt32BE(0);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Who holds a lock: the registry's holder row and Postgres' own view. */
export async function describeHolder(client, kind, name) {
  const key = lockKey(kind, name);
  const reg = await client.query('SELECT pid, host, command, started_at, child_pid FROM pst_holders WHERE lock_name = $1', [`${kind}:${name}`]).catch(() => ({ rows: [] }));
  const pgv = await client.query(
    `SELECT a.application_name, a.client_addr::text AS addr, a.backend_start
       FROM pg_locks l JOIN pg_stat_activity a ON a.pid = l.pid
      WHERE l.locktype = 'advisory' AND l.classid = $1::bigint::oid AND l.objid = $2::bigint::oid AND l.objsubid = 2 AND l.granted
        AND l.database = (SELECT oid FROM pg_database WHERE datname = current_database())`,
    [NS, key >>> 0],
  );
  const r = reg.rows[0];
  const a = pgv.rows[0];
  if (!r && !a) return 'unknown (the lock was free a moment ago)';
  const parts = [];
  if (r) parts.push(`pid ${r.pid} on ${r.host}, running "${r.command}" since ${new Date(r.started_at).toISOString()}`);
  if (a) parts.push(`connection "${a.application_name}"${a.addr ? ` from ${a.addr}` : ''}`);
  return parts.join('; ');
}

export function isAlive(pid) {
  try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; }
}

/**
 * A held lock. `lost` resolves if the connection drops while held.
 */
class HeldLock {
  constructor(client, kind, name) {
    this.client = client;
    this.kind = kind;
    this.name = name;
    this.released = false;
    let fire;
    this.lost = new Promise((r) => { fire = r; });
    this._fire = (err) => { if (!this.released) fire(err ?? new Error('connection ended')); };
    client.on('error', this._fire);
    client.on('end', () => this._fire());
    this.timer = setInterval(() => {
      client.query('SELECT 1').catch((e) => this._fire(e));
    }, HEARTBEAT_MS);
    this.timer.unref();
  }
  async release() {
    if (this.released) return;
    this.released = true;
    clearInterval(this.timer);
    await this.client.end().catch(() => {}); // ending the session releases the lock
  }
}

/**
 * Take a lock, waiting up to `timeoutSec` (0 = fail at once). Prints what it
 * waits on and who holds it at the start and every 30 s.
 *
 * `extraWait` (optional) is asked after the lock is granted: a non-null
 * string means "still busy, keep waiting" (an orphaned child of a killed pst).
 */
export async function acquire(baseUrl, { kind, name, what, timeoutSec, extraWait, onError } = {}) {
  const client = await connect(baseUrl, { db: REGISTRY_DB, application_name: appName(` ${kind}`), onError });
  const key = lockKey(kind, name);
  const start = Date.now();
  let lastReport = -Infinity;
  let haveLock = false;
  try {
    for (;;) {
      if (!haveLock) {
        haveLock = (await client.query('SELECT pg_try_advisory_lock($1::int, $2::int) AS got', [NS, key])).rows[0].got;
      }
      let busy = null;
      if (haveLock) {
        busy = extraWait ? await extraWait(client) : null;
        if (!busy) return new HeldLock(client, kind, name);
      }
      const waited = Date.now() - start;
      if (waited >= timeoutSec * 1000) {
        const who = busy ?? (await describeHolder(client, kind, name));
        throw new PstError(
          timeoutSec === 0
            ? `${what} is busy and the wait timeout is 0: held by ${who}`
            : `gave up after ${Math.round(waited / 1000)} s waiting for ${what}: held by ${who}`,
          { code: 'LOCK_TIMEOUT', hint: 'raise waitTimeoutSeconds or PST_WAIT_TIMEOUT, or see `pst status --all`' },
        );
      }
      if (waited - lastReport >= REPORT_EVERY_MS) {
        const who = busy ?? (await describeHolder(client, kind, name));
        log(`waiting for ${what} (${Math.round(waited / 1000)} s so far); held by ${who}`);
        lastReport = waited;
      }
      await sleep(POLL_MS);
    }
  } catch (err) {
    await client.end().catch(() => {});
    throw err;
  }
}

/**
 * Take ALL keys of one candidate group, trying groups in order, waiting until
 * some group is entirely free. Used for Redis blocks: a block is its DB
 * indexes, each locked by index, so two configs with different block sizes
 * never lease overlapping DBs.
 */
export async function acquireAnyGroup(baseUrl, { groups, kind, what, timeoutSec, describeBusy }) {
  const client = await connect(baseUrl, { db: REGISTRY_DB, application_name: appName(` ${kind}`) });
  const start = Date.now();
  let lastReport = -Infinity;
  try {
    for (;;) {
      for (let g = 0; g < groups.length; g++) {
        const got = [];
        let ok = true;
        for (const member of groups[g]) {
          const k = lockKey(kind, member);
          if ((await client.query('SELECT pg_try_advisory_lock($1::int, $2::int) AS got', [NS, k])).rows[0].got) got.push(k);
          else { ok = false; break; }
        }
        if (ok) return { index: g, lock: new HeldLock(client, kind, `group ${g}`) };
        for (const k of got) await client.query('SELECT pg_advisory_unlock($1::int, $2::int)', [NS, k]);
      }
      const waited = Date.now() - start;
      if (waited >= timeoutSec * 1000) {
        throw new PstError(
          `${timeoutSec === 0 ? 'no wait allowed and ' : `gave up after ${Math.round(waited / 1000)} s: `}every ${what} is leased${describeBusy ? `: ${await describeBusy(client)}` : ''}`,
          { code: 'LOCK_TIMEOUT', hint: 'raise waitTimeoutSeconds, lower redis.blockSize, or raise the server\'s `databases`' },
        );
      }
      if (waited - lastReport >= REPORT_EVERY_MS) {
        log(`waiting for a free ${what} (${Math.round(waited / 1000)} s so far)${describeBusy ? `; held by ${await describeBusy(client)}` : ''}`);
        lastReport = waited;
      }
      await sleep(POLL_MS);
    }
  } catch (err) {
    await client.end().catch(() => {});
    throw err;
  }
}

export const hostName = () => os.hostname();
