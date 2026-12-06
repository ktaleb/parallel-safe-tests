// The "test suite" the proofs run: it assumes it owns its database and its
// Redis DB, as real suites do. It empties both, writes 100 rows and 50 keys
// tagged with its own run id, waits, and checks it still sees exactly its own.
// SUITE_MS: how long to hold (default 1500). Exit 1 on any foreign or missing data.
const { Client } = require('pg');
const { createClient } = require('redis');

const run = `${process.pid}-${Math.random().toString(36).slice(2, 8)}`;
const hold = Number(process.env.SUITE_MS ?? 1500);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  const pg = new Client({ connectionString: process.env.DATABASE_URL });
  await pg.connect();
  const redis = process.env.REDIS_URL ? createClient({ url: process.env.REDIS_URL }) : null;
  if (redis) await redis.connect();
  await pg.query('TRUNCATE items');
  if (redis) await redis.flushDb();
  for (let i = 0; i < 100; i++) await pg.query('INSERT INTO items (run, n) VALUES ($1, $2)', [run, i]);
  if (redis) for (let i = 0; i < 50; i++) await redis.set(`k:${run}:${i}`, '1');
  await sleep(hold);
  const rows = (await pg.query('SELECT run, count(*)::int AS n FROM items GROUP BY run')).rows;
  const problems = [];
  if (rows.length !== 1 || rows[0].run !== run || rows[0].n !== 100) problems.push(`items: ${JSON.stringify(rows)}`);
  if (redis) {
    const keys = await redis.keys('*');
    const foreign = keys.filter((k) => !k.startsWith(`k:${run}:`)).length;
    if (keys.length !== 50 || foreign) problems.push(`redis: ${keys.length} keys, ${foreign} foreign`);
  }
  await pg.end();
  if (redis) await redis.quit();
  if (problems.length) { console.error(`FAIL ${run}: ${problems.join('; ')}`); process.exit(1); }
  console.log(`ok ${run}`);
})().catch((e) => { console.error(`FAIL ${run}: ${e.message}`); process.exit(1); });
