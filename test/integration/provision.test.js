// Provisioning: first runs racing on a fresh server, exit codes, the
// template cache, a migration change, and a failed template build.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { baseConfig, listDbs, makeRepo, pst, resetLab, suite, testEnv } from '../helpers.js';

test.before(() => resetLab());

test('three worktrees and three runs of one worktree, all started at once on a fresh server', async (t) => {
  const r = makeRepo({ worktrees: 2 });
  t.after(r.cleanup);
  const runs = await Promise.all([...r.trees, r.main, r.main].map((cwd) => pst(cwd, ['exec', '--', ...suite], { env: testEnv({ SUITE_MS: '300' }) })));
  for (const x of runs) assert.equal(x.code, 0, x.stderr + x.stdout);
  const builds = runs.filter((x) => /template .* built/.test(x.stderr)).length;
  assert.equal(builds, 1, 'exactly one run built the template; the others waited for it');
  const dbs = await listDbs();
  assert.equal(dbs.filter((d) => d.startsWith('pst_tpl_')).length, 1);
  assert.equal(dbs.filter((d) => d.startsWith('pst_tplbuild_')).length, 0);
  assert.equal(dbs.filter((d) => /^pst_(app|wt\d)_/.test(d)).length, 3, dbs.join(' '));
});

test('pst exits with the command\'s exit code', async (t) => {
  const r = makeRepo();
  t.after(r.cleanup);
  assert.equal((await pst(r.main, ['exec', '--', 'node', '-e', 'process.exit(7)'])).code, 7);
  assert.equal((await pst(r.main, ['exec', '--', 'node', '-e', 'process.exit(0)'])).code, 0);
});

test('a migration change rebuilds the template and re-clones the worktree database', async (t) => {
  const r = makeRepo();
  t.after(r.cleanup);
  assert.equal((await pst(r.main, ['exec', '--', ...suite], { env: testEnv({ SUITE_MS: '0' }) })).code, 0);
  const second = await pst(r.main, ['exec', '--', ...suite], { env: testEnv({ SUITE_MS: '0' }) });
  assert.equal(second.code, 0);
  assert.doesNotMatch(second.stderr, /building template|cloned/, 'nothing to do when nothing changed');
  fs.writeFileSync(path.join(r.main, 'migrations', '002_more.sql'), 'ALTER TABLE items ADD COLUMN note text;');
  const check = ['node', '-e', "const {Client}=require('pg');const c=new Client({connectionString:process.env.DATABASE_URL});c.connect().then(()=>c.query('SELECT note FROM items')).then(()=>c.end()).catch(e=>{console.error(e.message);process.exit(1)})"];
  const third = await pst(r.main, ['exec', '--', ...check]);
  assert.equal(third.code, 0, third.stderr);
  assert.match(third.stderr, /building template/);
  assert.match(third.stderr, /schema changed/);
});

test('a failed template build leaves no database behind and fails the run', async (t) => {
  await resetLab();
  const r = makeRepo();
  t.after(r.cleanup);
  const x = await pst(r.main, ['exec', '--', ...suite], { env: testEnv({ FAIL_MIGRATE: '1' }) });
  assert.notEqual(x.code, 0);
  assert.match(x.stderr, /FAIL_MIGRATE is set/, 'the migrate output is shown');
  const dbs = await listDbs();
  assert.deepEqual(dbs.filter((d) => d !== 'pst_registry'), [], dbs.join(' '));
  const ok = await pst(r.main, ['exec', '--', ...suite], { env: testEnv({ SUITE_MS: '0' }) });
  assert.equal(ok.code, 0, 'the next run builds it cleanly');
});

test('a database with a worktree\'s name that pst did not make is refused, not used or dropped', async (t) => {
  const r = makeRepo();
  t.after(r.cleanup);
  const { admin } = await import('../helpers.js');
  const c = await admin();
  await c.query('CREATE DATABASE pst_handmade');
  await c.end();
  const x = await pst(r.main, ['exec', '--', ...suite], { env: testEnv({ PST_NAME: 'pst_handmade' }) });
  assert.notEqual(x.code, 0);
  assert.match(x.stderr, /pst_handmade/);
  assert.ok((await listDbs()).includes('pst_handmade'), 'still there');
});

test('CI passes through; a nested pst passes through; PST=off passes through', async (t) => {
  await resetLab();
  const { HAS_REDIS } = await import('../helpers.js');
  const r = makeRepo({ config: baseConfig({ env: { DATABASE_URL: '{pg.url}', ...(HAS_REDIS ? { REDIS_URL: '{redis.url}' } : {}), SEEN: '{pg.db}' } }) });
  t.after(r.cleanup);
  const show = ['node', '-e', 'console.log("SEEN=" + (process.env.SEEN ?? "none"))'];
  for (const env of [{ CI: 'true' }, { PST_ACTIVE: '1' }, { PST: 'off' }]) {
    const x = await pst(r.main, ['exec', '--', ...show], { env: testEnv(env) });
    assert.equal(x.code, 0);
    assert.match(x.stdout, /SEEN=none/, JSON.stringify(env));
  }
  assert.deepEqual(await listDbs(), [], 'nothing was created');
  const managed = await pst(r.main, ['exec', '--', ...show], { env: testEnv({ CI: 'true', PST_IN_CI: 'manage' }) });
  assert.match(managed.stdout, /SEEN=pst_app_/);
});
