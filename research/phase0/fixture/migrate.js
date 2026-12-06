const { Client } = require('pg');
const env = require('./env');
(async () => {
  const c = new Client({ connectionString: env('DATABASE_URL') });
  await c.connect();
  await c.query('CREATE TABLE IF NOT EXISTS items (id serial PRIMARY KEY, run text NOT NULL)');
  await c.end();
  console.log('migrated');
})().catch((e) => { console.error(e.message); process.exit(1); });
