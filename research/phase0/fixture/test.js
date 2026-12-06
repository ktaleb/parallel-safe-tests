// A suite that does what real suites do: wipe the tables, write fixtures,
// then assert on what it wrote. Two runs on one database break each other.
const { Client } = require('pg');
const { createClient } = require('redis');
const env = require('./env');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const RUN = `${process.pid}-${Math.random().toString(36).slice(2, 8)}`;
const ROWS = 100, KEYS = 50;

(async () => {
  const dbUrl = env('DATABASE_URL'), redisUrl = env('REDIS_URL');
  const db = new Client({ connectionString: dbUrl });
  await db.connect();
  const dbName = (await db.query('SELECT current_database() AS d')).rows[0].d;
  const r = redisUrl ? createClient({ url: redisUrl }) : null;
  if (r) await r.connect();
  console.log(`[fixture] run ${RUN} db=${dbName} redis=${redisUrl ? new URL(redisUrl).pathname : 'none'}`);
  await db.query('TRUNCATE items RESTART IDENTITY');
  if (r) await r.flushDb();
  for (let i = 0; i < ROWS; i++) {
    await db.query('INSERT INTO items (run) VALUES ($1)', [RUN]);
    if (r && i < KEYS) await r.set(`k${i}`, RUN);
    if (i % 10 === 0) await sleep(20 + Math.random() * 30);
  }
  await sleep(300);
  const { rows } = await db.query('SELECT count(*)::int AS n, count(*) FILTER (WHERE run <> $1)::int AS foreign FROM items', [RUN]);
  const failures = [];
  if (rows[0].n !== ROWS || rows[0].foreign !== 0) failures.push(`postgres: expected ${ROWS} rows of mine, found ${rows[0].n} (${rows[0].foreign} from another run)`);
  if (r) {
    const size = await r.dbSize();
    const mine = (await r.mGet(Array.from({ length: KEYS }, (_, i) => `k${i}`))).filter((v) => v === RUN).length;
    if (size !== KEYS || mine !== KEYS) failures.push(`redis: expected ${KEYS} keys of mine, found ${size} keys, ${mine} mine`);
    await r.quit();
  }
  await db.end();
  if (failures.length) { console.log(`[fixture] FAIL ${failures.join('; ')}`); process.exit(1); }
  console.log('[fixture] PASS');
})().catch((e) => { console.log(`[fixture] ERROR ${e.message}`); process.exit(2); });
