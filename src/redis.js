// Redis data is per-run scratch, so a run LEASES a block of logical DB
// indexes; no worktree owns one. Each index is locked with a Postgres advisory
// lock (a crash frees it; no TTL can expire under a paused process and hand
// the block to a second run), and every DB of the block is flushed when
// leased. Locks are by index, not by server, so two URLs for one server can
// never lease the same DB twice. The price: projects on different Redis
// servers that share a Postgres also share the index space.

import { createClient } from 'redis';
import { acquireAnyGroup, lockKey, NS } from './locks.js';
import { PstError } from './redact.js';

export function redisUrlFor(url, db) {
  const u = new URL(url);
  u.pathname = `/${db}`;
  return u.toString();
}

async function open(url) {
  const c = createClient({ url, socket: { reconnectStrategy: false, connectTimeout: 10_000 } });
  c.on('error', () => {});
  try {
    await c.connect();
  } catch (err) {
    throw new PstError(`cannot connect to Redis at ${url}: ${err.message}`, { code: 'REDIS_CONNECT' });
  }
  return c;
}

/** Version, cluster mode, and how many logical DBs the server has. */
export async function inspectRedis(url) {
  const c = await open(url);
  try {
    const server = await c.info('server');
    const version = /redis_version:([^\r\n]+)/.exec(server)?.[1] ?? 'unknown';
    const cluster = /cluster_enabled:1/.test(await c.info('cluster'));
    let databases = null;
    try {
      const r = await c.configGet('databases');
      databases = Number(r.databases ?? Object.values(r)[0]);
    } catch {
      databases = null; // CONFIG disabled; probe instead
    }
    if (!databases) {
      let lo = 1, hi = 1024; // largest index that SELECT accepts, plus one
      while (lo < hi) {
        const mid = Math.ceil((lo + hi) / 2);
        try { await c.select(mid - 1); lo = mid; } catch { hi = mid - 1; }
      }
      databases = lo;
      await c.select(0).catch(() => {});
    }
    return { version, cluster, databases };
  } finally {
    await c.quit().catch(() => {});
  }
}

/** Blocks of `size` consecutive indexes, skipping reserved ones. */
export function redisBlocks(databases, size, reserve = [0]) {
  const free = [];
  for (let i = 0; i < databases; i++) if (!reserve.includes(i)) free.push(i);
  const blocks = [];
  for (let i = 0; i + size <= free.length; i += size) blocks.push(free.slice(i, i + size));
  return blocks;
}

/** Refuse a server blocks cannot be made on. */
export function checkRedisShape(info, cfg) {
  if (info.cluster) throw new PstError('Redis Cluster has only db 0, so runs cannot get DBs of their own', { code: 'REDIS_CLUSTER', hint: 'use a standalone Redis for tests, or set "redis": false' });
  const blocks = redisBlocks(info.databases, cfg.blockSize, cfg.reserve);
  if (blocks.length === 0) {
    throw new PstError(
      `Redis has ${info.databases} logical DB(s); with ${cfg.reserve.length} reserved, not one block of ${cfg.blockSize} fits`,
      { code: 'REDIS_TOO_SMALL', hint: 'raise `databases` in redis.conf, lower redis.blockSize, or set "redis": false' },
    );
  }
  return blocks;
}

/** Lease a block for this run, flush it, and return { dbs, url, lock }. */
export async function leaseRedisBlock({ baseUrl, redis: cfg, timeoutSec }) {
  const info = await inspectRedis(cfg.url);
  const blocks = checkRedisShape(info, cfg);
  const { index, lock } = await acquireAnyGroup(baseUrl, {
    groups: blocks.map((b) => b.map(String)),
    kind: 'redis-db',
    what: `Redis block of ${cfg.blockSize} DB(s) (${blocks.length} exist)`,
    timeoutSec,
    describeBusy: async (c) => {
      const r = await c.query(`SELECT command, pid, host FROM pst_holders WHERE lock_name LIKE 'redis:%' ORDER BY started_at`).catch(() => ({ rows: [] }));
      return r.rows.map((h) => `pid ${h.pid}@${h.host} "${h.command}"`).join(', ') || 'other runs';
    },
  });
  const dbs = blocks[index];
  try {
    const c = await open(cfg.url);
    try {
      for (const db of dbs) { await c.select(db); await c.flushDb(); }
    } finally {
      await c.quit().catch(() => {});
    }
  } catch (err) {
    await lock.release();
    throw err;
  }
  return { dbs, url: redisUrlFor(cfg.url, dbs[0]), lock, info, block: index };
}

export { lockKey, NS };
