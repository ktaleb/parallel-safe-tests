const { drizzle } = require('drizzle-orm/node-postgres');
const { sql } = require('drizzle-orm');
const { Pool } = require('pg');
const { items } = require('../src/schema');

const pool = new Pool({ connectionString: process.env.DATABASE_URL });
const db = drizzle(pool);
beforeEach(() => db.execute(sql`TRUNCATE items`));
afterAll(() => pool.end());

test('sees only its own rows', async () => {
  await db.insert(items).values([{ name: 'a' }, { name: 'b' }]);
  const [{ n }] = (await db.execute(sql`SELECT count(*)::int AS n FROM items`)).rows;
  expect(n).toBe(2);
});
