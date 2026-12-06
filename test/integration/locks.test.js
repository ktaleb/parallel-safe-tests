// Waiting, timeouts, crashes and a lost lock connection.
import test from 'node:test';
import assert from 'node:assert/strict';
import { HAS_REDIS, admin, baseConfig, holder, isAlive, makeRepo, nameOf, pst, resetLab, sleep, suite, testEnv, waitFor } from '../helpers.js';

test.before(() => resetLab());

/** Start a long run and wait until its command is running. */
async function startHolding(cwd, ms, extraEnv = {}) {
  const name = await nameOf(cwd);
  let child;
  const done = pst(cwd, ['exec', '--', ...suite], { env: testEnv({ SUITE_MS: String(ms), ...extraEnv }), onSpawn: (c) => { child = c; } });
  const h = await waitFor(async () => { const x = await holder(`db:${name}`); return x?.child_pid ? x : null; }, 30_000, 'the command to start');
  return { name, done, pstPid: child.pid, childPid: h.child_pid };
}

test('a second run of one worktree waits, says who holds it, then runs', async (t) => {
  const r = makeRepo();
  t.after(r.cleanup);
  await pst(r.main, ['exec', '--', 'node', '-e', '0']); // build first, so timing below is only the wait
  const a = await startHolding(r.main, 3000);
  const t0 = Date.now();
  const b = await pst(r.main, ['exec', '--', ...suite], { env: testEnv({ SUITE_MS: '0' }) });
  const ra = await a.done;
  assert.equal(ra.code, 0, ra.stderr);
  assert.equal(b.code, 0, b.stderr);
  assert.match(b.stderr, new RegExp(`waiting for this worktree's databases .*held by pid ${a.pstPid} on `));
  assert.match(b.stderr, /node suite\.cjs/, 'the holder\'s command is named');
  assert.ok(Date.now() - t0 >= 1500, 'it really waited');
});

test('wait timeout 0 fails at once; a short timeout gives up and names the holder', async (t) => {
  const r = makeRepo();
  t.after(r.cleanup);
  const a = await startHolding(r.main, 6000);
  const t0 = Date.now();
  const zero = await pst(r.main, ['exec', '--', 'node', '-e', '0'], { env: testEnv({ PST_WAIT_TIMEOUT: '0' }) });
  assert.equal(zero.code, 1);
  assert.match(zero.stderr, /busy and the wait timeout is 0: held by pid \d+ on /);
  assert.ok(Date.now() - t0 < 5000, `failed at once (${Date.now() - t0} ms incl. node start)`);
  const two = await pst(r.main, ['exec', '--', 'node', '-e', '0'], { env: testEnv({ PST_WAIT_TIMEOUT: '2' }) });
  assert.equal(two.code, 1);
  assert.match(two.stderr, /gave up after 2 s waiting/);
  assert.equal((await a.done).code, 0);
});

test('kill -9 of pst: the watchdog stops its command, the lock is free, the next run works', async (t) => {
  const r = makeRepo();
  t.after(r.cleanup);
  const a = await startHolding(r.main, 60_000);
  process.kill(a.pstPid, 'SIGKILL');
  await waitFor(() => !isAlive(a.childPid), 15_000, 'the watchdog to stop the orphaned command');
  const b = await pst(r.main, ['exec', '--', ...suite], { env: testEnv({ SUITE_MS: '0', PST_WAIT_TIMEOUT: '10' }) });
  assert.equal(b.code, 0, b.stderr);
});

test('kill -9 of pst with no watchdog: the next run waits for the orphaned command, not just the lock', async (t) => {
  const r = makeRepo();
  t.after(r.cleanup);
  const a = await startHolding(r.main, 5000, { PST_TEST_NO_WATCHDOG: '1' });
  process.kill(a.pstPid, 'SIGKILL');
  await sleep(500);
  if (process.platform === 'win32') {
    // Node puts its children in a job object that ends them with it, so on
    // Windows a killed pst leaves no orphan to wait for.
    assert.equal(isAlive(a.childPid), false, 'the command died with pst');
    const b = await pst(r.main, ['exec', '--', ...suite], { env: testEnv({ SUITE_MS: '0', PST_WAIT_TIMEOUT: '5' }) });
    assert.equal(b.code, 0, b.stderr);
    return;
  }
  assert.ok(isAlive(a.childPid), 'the command outlived pst');
  const b = await pst(r.main, ['exec', '--', ...suite], { env: testEnv({ SUITE_MS: '0' }) });
  assert.equal(b.code, 0, b.stderr);
  assert.match(b.stderr, /command of a pst that was killed/);
  assert.equal(isAlive(a.childPid), false);
});

test('kill -9 of the command: pst exits non-zero and releases everything', async (t) => {
  const r = makeRepo();
  t.after(r.cleanup);
  const a = await startHolding(r.main, 60_000);
  // On Windows the recorded pid is the shell; kill its whole tree.
  if (process.platform === 'win32') {
    const { execFileSync } = await import('node:child_process');
    execFileSync('taskkill', ['/PID', String(a.childPid), '/T', '/F'], { stdio: 'ignore' });
  } else process.kill(a.childPid, 'SIGKILL');
  const ra = await a.done;
  assert.notEqual(ra.code, 0);
  const b = await pst(r.main, ['exec', '--', ...suite], { env: testEnv({ SUITE_MS: '0', PST_WAIT_TIMEOUT: '0' }) });
  assert.equal(b.code, 0, b.stderr);
});

test('losing the lock connection stops the command and exits 75', async (t) => {
  const r = makeRepo();
  t.after(r.cleanup);
  const a = await startHolding(r.main, 60_000);
  const c = await admin();
  const killed = await c.query(`SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE application_name = $1`, [`pst ${a.pstPid}@${(await import('node:os')).hostname()} db`.slice(0, 63)]);
  await c.end();
  assert.equal(killed.rowCount, 1, 'found the lock connection');
  const ra = await a.done;
  assert.equal(ra.code, 75, ra.stderr);
  assert.match(ra.stderr, /lost the connection holding this worktree's lock/);
  await waitFor(() => !isAlive(a.childPid), 15_000, 'the command to stop');
});

test('Redis: when every block is leased, a run waits (or fails at once with timeout 0)', { skip: !HAS_REDIS && 'no Redis on this machine' }, async (t) => {
  // 16 DBs, 15 reserved: exactly one block.
  const cfg = baseConfig({ redis: { url: (await import('../helpers.js')).REDIS_URL, reserve: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14] } });
  const r = makeRepo({ worktrees: 1, config: cfg });
  t.after(r.cleanup);
  await pst(r.trees[1], ['exec', '--', 'node', '-e', '0']);
  const a = await startHolding(r.main, 3000);
  const zero = await pst(r.trees[1], ['exec', '--', 'node', '-e', '0'], { env: testEnv({ PST_WAIT_TIMEOUT: '0' }) });
  assert.equal(zero.code, 1);
  assert.match(zero.stderr, /every Redis block of 1 DB\(s\) \(1 exist\) is leased: pid \d+@/);
  const b = await pst(r.trees[1], ['exec', '--', ...suite], { env: testEnv({ SUITE_MS: '0' }) });
  assert.equal(b.code, 0, b.stderr);
  assert.match(b.stderr, /waiting for a free Redis block/);
  assert.equal((await a.done).code, 0);
});
