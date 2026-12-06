// prune never touches what pst does not own; refusals before anything is created.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { execFileSync } from 'node:child_process';
import { HAS_BOUNCER, admin, baseConfig, BOUNCER_URL, listDbs, makeRepo, nameOf, pst, resetLab, suite, testEnv } from '../helpers.js';
import { prune } from '../../src/prune.js';

test.before(() => resetLab());

test('prune drops only a gone worktree\'s databases; look-alikes, edited and held ones are left', async (t) => {
  const r = makeRepo({ worktrees: 3 });
  t.after(r.cleanup);
  for (const cwd of r.trees) assert.equal((await pst(cwd, ['exec', '--', ...suite], { env: testEnv({ SUITE_MS: '0' }) })).code, 0);
  const [, gone, edited, live] = await Promise.all(r.trees.map(nameOf));
  // Look-alikes nobody registered: one with pst's exact shape, one outside the prefix.
  const c = await admin();
  await c.query('CREATE DATABASE pst_wt9_0123456789');
  await c.query('CREATE DATABASE lookalike_pst_wt1');
  // A registered database whose comment someone changed: no longer provably ours.
  await c.query(`COMMENT ON DATABASE "${edited}" IS 'hand edited'`);
  await c.end();
  // Remove two worktrees (one folder deleted, one through git), keep the third.
  execFileSync('git', ['worktree', 'remove', '--force', r.trees[1]], { cwd: r.main });
  fs.rmSync(r.trees[2], { recursive: true, force: true });

  const dry = await pst(r.main, ['prune']);
  assert.equal(dry.code, 0);
  assert.match(dry.stdout, new RegExp(`would drop ${gone}`));
  assert.match(dry.stdout, new RegExp(`skip ${edited}.*comment does not match`));
  assert.match(dry.stdout, /dry run: nothing was changed/);
  assert.ok((await listDbs()).includes(gone), 'dry run changed nothing');

  const applied = await pst(r.main, ['prune', '--apply']);
  assert.equal(applied.code, 0, applied.stderr);
  const after = await listDbs();
  assert.ok(!after.includes(gone), 'the gone worktree\'s database was dropped');
  for (const keep of [edited, live, 'pst_wt9_0123456789']) assert.ok(after.includes(keep), `${keep} kept`);
  const c2 = await admin();
  const look = await c2.query(`SELECT 1 FROM pg_database WHERE datname = 'lookalike_pst_wt1'`);
  await c2.query('DROP DATABASE lookalike_pst_wt1');
  await c2.end();
  assert.equal(look.rowCount, 1, 'outside the prefix: untouched');
});

test('prune skips a database whose worktree lock is held by a running run', async (t) => {
  await resetLab();
  const r = makeRepo({ worktrees: 1 });
  t.after(r.cleanup);
  assert.equal((await pst(r.trees[1], ['exec', '--', ...suite], { env: testEnv({ SUITE_MS: '0' }) })).code, 0);
  const name = await nameOf(r.trees[1]);
  // Hold that worktree's lock from a long run, then make the folder look gone
  // to prune by moving it (the run keeps going from its own process).
  const { holder, waitFor } = await import('../helpers.js');
  const running = pst(r.trees[1], ['exec', '--', ...suite], { env: testEnv({ SUITE_MS: '6000' }) });
  await waitFor(async () => (await holder(`db:${name}`))?.child_pid, 30_000, 'the run to start');
  execFileSync('git', ['worktree', 'prune'], { cwd: r.main }); // no-op: still listed
  const res = await prune(baseConfig().postgres.url, { apply: true, olderThanDays: 0, now: Date.now() + 86_400_000 });
  const mine = res.drops.find((d) => d.db === name);
  assert.ok(mine?.skipped?.includes('a run holds it'), JSON.stringify(res.drops));
  assert.equal((await running).code, 0, 'the run was not disturbed');
  assert.ok((await listDbs()).includes(name));
});

test('templates nothing uses are pruned once they are not recent', async (t) => {
  await resetLab();
  const r = makeRepo();
  t.after(r.cleanup);
  assert.equal((await pst(r.main, ['exec', '--', 'node', '-e', '0'])).code, 0);
  fs.writeFileSync(`${r.main}/migrations/002.sql`, 'SELECT 1;');
  assert.equal((await pst(r.main, ['exec', '--', 'node', '-e', '0'])).code, 0);
  const tpls = (await listDbs()).filter((d) => d.startsWith('pst_tpl_'));
  assert.equal(tpls.length, 2);
  const url = baseConfig().postgres.url;
  const soon = await prune(url, { apply: true });
  assert.equal(soon.drops.length, 0, 'a template used minutes ago is kept');
  const later = await prune(url, { apply: true, now: Date.now() + 3_600_000 });
  assert.equal(later.drops.filter((d) => d.done).length, 1, JSON.stringify(later));
  assert.equal((await listDbs()).filter((d) => d.startsWith('pst_tpl_')).length, 1, 'the current one is kept');
  assert.equal((await pst(r.main, ['exec', '--', 'node', '-e', '0'])).code, 0, 'and still works');
});

test('a transaction-pooled URL is refused before anything is created', { skip: !HAS_BOUNCER && 'no PgBouncer on this machine' }, async (t) => {
  await resetLab();
  const r = makeRepo();
  t.after(r.cleanup);
  const x = await pst(r.main, ['exec', '--', 'node', '-e', '0'], { env: testEnv({ PST_POSTGRES_URL: BOUNCER_URL }) });
  assert.equal(x.code, 1);
  assert.match(x.stderr, /transaction-mode connection pooler/);
  assert.doesNotMatch(x.stderr, /pstpw/, 'password redacted');
  assert.deepEqual(await listDbs(), []);
  const d = await pst(r.main, ['doctor'], { env: testEnv({ PST_POSTGRES_URL: BOUNCER_URL }) });
  assert.equal(d.code, 1);
  assert.match(d.stdout, /✗ pooler/);
});

test('a non-local host and NODE_ENV=production are refused before connecting', async (t) => {
  const r = makeRepo();
  t.after(r.cleanup);
  const remote = await pst(r.main, ['exec', '--', 'node', '-e', '0'], { env: testEnv({ PST_POSTGRES_URL: 'postgresql://u:secret@db.example.com/postgres' }) });
  assert.equal(remote.code, 1);
  assert.match(remote.stderr, /db\.example\.com/);
  assert.match(remote.stderr, /allowHosts/);
  assert.doesNotMatch(remote.stderr, /secret/);
  const prod = await pst(r.main, ['exec', '--', 'node', '-e', '0'], { env: testEnv({ NODE_ENV: 'production' }) });
  assert.equal(prod.code, 1);
  assert.match(prod.stderr, /production/);
});
