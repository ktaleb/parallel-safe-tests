// A minimal migrator for the tests: applies migrations/*.sql in order, once.
// FAIL_MIGRATE=1 fails after the first file; MIGRATE_SLEEP_MS sleeps first.
const fs = require('node:fs');
const path = require('node:path');
const { Client } = require('pg');

(async () => {
  if (process.env.MIGRATE_SLEEP_MS) await new Promise((r) => setTimeout(r, Number(process.env.MIGRATE_SLEEP_MS)));
  const c = new Client({ connectionString: process.env.DATABASE_URL });
  await c.connect();
  await c.query('CREATE TABLE IF NOT EXISTS _migrations (name text PRIMARY KEY)');
  const dir = path.join(__dirname, 'migrations');
  for (const f of fs.readdirSync(dir).filter((x) => x.endsWith('.sql')).sort()) {
    if ((await c.query('SELECT 1 FROM _migrations WHERE name = $1', [f])).rowCount) continue;
    await c.query(fs.readFileSync(path.join(dir, f), 'utf8'));
    await c.query('INSERT INTO _migrations VALUES ($1)', [f]);
    console.log(`applied ${f}`);
    if (process.env.FAIL_MIGRATE === '1') throw new Error('FAIL_MIGRATE is set');
  }
  await c.end();
})().catch((e) => { console.error(`migrate failed: ${e.message}`); process.exit(1); });
