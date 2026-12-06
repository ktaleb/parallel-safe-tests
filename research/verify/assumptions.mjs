// Checks the design's unverified assumptions against the lab (test/lab/compose.yml).
import pg from 'pg';
const url = (port, db = 'postgres') => `postgresql://pst:pstpw@127.0.0.1:${port}/${db}`;
async function q(u, sql) { const c = new pg.Client({ connectionString: u }); await c.connect(); try { return (await c.query(sql)).rows; } finally { await c.end(); } }
for (const v of [14, 15, 16, 17]) {
  const u = url(55400 + v);
  const out = [];
  await q(u, 'DROP DATABASE IF EXISTS pst_verify_clone'); await q(u, 'DROP DATABASE IF EXISTS pst_verify_tpl');
  await q(u, 'CREATE DATABASE pst_verify_tpl');
  await q(url(55400 + v, 'pst_verify_tpl'), 'CREATE TABLE t(x int); INSERT INTO t VALUES (1)');
  await q(u, 'ALTER DATABASE pst_verify_tpl WITH ALLOW_CONNECTIONS false IS_TEMPLATE true');
  try { await q(url(55400 + v, 'pst_verify_tpl'), 'select 1'); out.push('connect to locked template: ALLOWED (bad)'); } catch (e) { out.push(`connect refused: ${e.code}`); }
  await q(u, 'CREATE DATABASE pst_verify_clone TEMPLATE pst_verify_tpl');
  out.push(`clone rows=${(await q(url(55400 + v, 'pst_verify_clone'), 'select count(*)::int n from t'))[0].n}`);
  await q(u, "COMMENT ON DATABASE pst_verify_clone IS 'pst:1 test'");
  out.push(`comment=${(await q(u, "select shobj_description(oid,'pg_database') d from pg_database where datname='pst_verify_clone'"))[0].d}`);
  // advisory locks are per database: same key on two databases does not conflict
  const a = new pg.Client({ connectionString: u }), b = new pg.Client({ connectionString: url(55400 + v, 'pst_verify_clone') });
  await a.connect(); await b.connect();
  const ga = (await a.query('select pg_try_advisory_lock(1,2) g')).rows[0].g, gb = (await b.query('select pg_try_advisory_lock(1,2) g')).rows[0].g;
  out.push(`same lock key on two databases: both granted=${ga && gb}`);
  await a.end(); await b.end();
  await q(u, 'DROP DATABASE pst_verify_clone'); await q(u, 'ALTER DATABASE pst_verify_tpl WITH IS_TEMPLATE false'); await q(u, 'DROP DATABASE pst_verify_tpl');
  const ver = (await q(u, 'show server_version_num'))[0].server_version_num;
  console.log(`PG ${v} (${ver}): ${out.join('; ')}`);
}
// pooler probes through PgBouncer (transaction mode) vs direct
for (const [label, port] of [['direct pg17', 55417], ['pgbouncer', 56432]]) {
  const r = await q(url(port), 'select inet_server_port() p, pg_backend_pid() pid');
  let pm; try { pm = JSON.stringify(await q(url(port), 'SHOW pool_mode')); } catch (e) { pm = `error ${e.code}: ${e.message}`; }
  console.log(`${label} (url port ${port}): inet_server_port=${r[0].p}; SHOW pool_mode -> ${pm}`);
}
