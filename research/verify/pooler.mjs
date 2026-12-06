// Pooler proof: a direct backend's pid is never another session's pid.
// Under transaction pooling, the server connection our statement ran on goes back to the pool
// and the next client (LIFO by default in PgBouncer) gets that same backend.
import pg from 'pg';
async function probe(u) {
  const a = new pg.Client({ connectionString: u }); await a.connect();
  const p1 = (await a.query('select pg_backend_pid() p')).rows[0].p;
  const others = [];
  try {
    for (let i = 0; i < 3; i++) {
      const b = new pg.Client({ connectionString: u }); await b.connect(); others.push(b);
      await b.query('BEGIN');
      if ((await b.query('select pg_backend_pid() p')).rows[0].p === p1) return 'POOLED (another session got our backend)';
    }
    const p2 = (await a.query('select pg_backend_pid() p')).rows[0].p;
    return p2 !== p1 ? 'POOLED (our backend changed)' : 'direct';
  } finally { for (const b of others) await b.end(); await a.end(); }
}
for (const [l, p] of [['direct pg17', 55417], ['pgbouncer transaction', 56432]]) {
  const r = []; for (let i = 0; i < 5; i++) r.push(await probe(`postgresql://pst:pstpw@127.0.0.1:${p}/postgres`));
  console.log(l, '->', r.join(' | '));
}
