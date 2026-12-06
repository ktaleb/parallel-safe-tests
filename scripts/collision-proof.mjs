// The proof in the README: three worktrees run the same suite at the same
// time, 50 rounds, first all pointed at one database and one Redis DB (what
// happens without pst), then through `pst exec`. A round fails when any of
// the three runs fails. Against the LAB servers only (test/lab/compose.yml).
//   node scripts/collision-proof.mjs [rounds] > docs/proof/collision.txt
import os from 'node:os';
import { HAS_REDIS, admin, makeRepo, pst, PG_URL, REDIS_URL, resetLab, run, suite, testEnv } from '../test/helpers.js';

const rounds = Number(process.argv[2] ?? 50);
const hold = '500';
const say = (s) => process.stdout.write(`${s}\n`);

await resetLab();
const r = makeRepo({ worktrees: 2 });
say(`collision proof, ${new Date().toISOString()}, node ${process.version}, ${os.platform()}`);
say(`3 worktrees x ${rounds} rounds, suite holds its data ${hold} ms; server ${PG_URL.replace(/:[^:@/]*@/, ':***@')}`);

// Without pst: the usual setup, one test database shared by every checkout.
const c = await admin();
await c.query('DROP DATABASE IF EXISTS collide_shared WITH (FORCE)');
await c.query('CREATE DATABASE collide_shared');
await c.end();
const shared = PG_URL.replace(/\/postgres$/, '/collide_shared');
const c2 = await admin(shared);
await c2.query('CREATE TABLE items (id serial PRIMARY KEY, run text NOT NULL, n int NOT NULL)');
await c2.end();
const plainEnv = testEnv({ DATABASE_URL: shared, ...(HAS_REDIS ? { REDIS_URL: `${REDIS_URL}/15` } : {}), SUITE_MS: hold });

async function rounds_(label, one) {
  let failed = 0;
  const samples = [];
  for (let i = 1; i <= rounds; i++) {
    const res = await Promise.all(r.trees.map(one));
    const bad = res.filter((x) => x.code !== 0);
    if (bad.length) {
      failed++;
      if (samples.length < 3) samples.push(`  round ${i}: ${bad.map((b) => (b.stderr + b.stdout).split('\n').find((l) => /FAIL|pst:/.test(l)) ?? `exit ${b.code}`).join(' | ')}`);
    }
  }
  say(`\n${label}: ${failed} of ${rounds} rounds failed, ${rounds - failed} passed`);
  for (const s of samples) say(s);
  return failed;
}

const without = await rounds_('WITHOUT pst (one shared database and Redis DB)', (cwd) => run('node', suite.slice(1), { cwd, env: plainEnv }));
// warm the templates once so round 1 is not special
await Promise.all(r.trees.map((cwd) => pst(cwd, ['exec', '--', 'node', '-e', '0'])));
const withPst = await rounds_('WITH pst exec', (cwd) => pst(cwd, ['exec', '--', ...suite], { env: testEnv({ SUITE_MS: hold }) }));

const c3 = await admin();
await c3.query('DROP DATABASE IF EXISTS collide_shared WITH (FORCE)');
await c3.end();
await r.cleanup();
say(`\nresult: without ${without}/${rounds} failed; with ${withPst}/${rounds} failed`);
process.exitCode = withPst === 0 ? 0 : 1;
