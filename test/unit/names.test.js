import test from 'node:test';
import assert from 'node:assert/strict';
import { assertManagedName, checkOverrideName, isManagedName, suffixBudget, worktreeName, MAX_IDENT } from '../../src/names.js';

test('worktree names are prefixed, slugged, hashed and at most 63 bytes', () => {
  const n = worktreeName('c:\\users\\me\\repo-feature.x');
  assert.match(n, /^pst_repo_feature_x_[0-9a-f]{10}$/);
  const long = worktreeName(`/home/me/${'a'.repeat(200)}`, suffixBudget({ perWorker: 16, extras: ['shadow'] }));
  assert.ok(Buffer.byteLength(long) + suffixBudget({ perWorker: 16, extras: ['shadow'] }) <= MAX_IDENT);
});

test('two paths that agree for 63 bytes still get different names', () => {
  const a = worktreeName(`/x/${'b'.repeat(80)}1`);
  const b = worktreeName(`/x/${'b'.repeat(80)}2`);
  assert.notEqual(a, b);
});

test('a folder name with nothing sluggable still names', () => {
  assert.match(worktreeName('/tmp/ünïcødé'), /^pst_(wt|n_c_d)_[0-9a-f]{10}$/);
  assert.match(worktreeName('/tmp/!!!'), /^pst_wt_[0-9a-f]{10}$/);
});

test('only managed names pass', () => {
  for (const ok of ['pst_a', 'pst_registry', 'pst_x_w3']) assert.ok(isManagedName(ok));
  for (const bad of ['postgres', 'template1', 'PST_A', 'pst_a;drop', 'pst_"a"', 'xpst_a', `pst_${'a'.repeat(60)}`]) {
    assert.equal(isManagedName(bad), false, bad);
    assert.throws(() => assertManagedName(bad));
  }
});

test('PST_NAME must be managed, not reserved, and leave room for suffixes', () => {
  assert.equal(checkOverrideName('pst_mine'), 'pst_mine');
  for (const bad of ['mine', 'pst_registry', 'pst_tpl_x', 'pst_tplbuild_x']) assert.throws(() => checkOverrideName(bad));
  assert.throws(() => checkOverrideName(`pst_${'a'.repeat(57)}`, 4));
});
