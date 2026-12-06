import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { normalizePath, resolveIdentity } from '../../src/identity.js';

test('Windows paths: case, separators, long-path prefixes and trailing slashes fold to one', () => {
  const forms = ['C:\\Repo\\App', 'c:/repo/app', 'C:\\REPO\\APP\\', '\\\\?\\C:\\Repo\\App', 'C:\\Repo\\\\App'];
  const out = new Set(forms.map((p) => normalizePath(p, 'win32')));
  assert.deepEqual([...out], ['c:\\repo\\app']);
  assert.equal(normalizePath('\\\\?\\UNC\\server\\share\\x', 'win32'), '\\\\server\\share\\x');
  assert.equal(normalizePath('C:/', 'win32'), 'c:\\');
});

test('POSIX paths keep their case', () => {
  assert.equal(normalizePath('/Home/Me/Repo/', 'linux'), '/Home/Me/Repo');
  assert.notEqual(normalizePath('/a/B', 'darwin'), normalizePath('/a/b', 'darwin'));
});

test('a link (junction on Windows, symlink elsewhere) to a checkout is the same identity', (t) => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'pst-id-'));
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  const real = path.join(base, 'Real');
  fs.mkdirSync(real);
  execFileSync('git', ['init', '-q'], { cwd: real });
  const link = path.join(base, 'link');
  fs.symlinkSync(real, link, 'junction');
  const a = resolveIdentity({ cwd: real, env: {} });
  const b = resolveIdentity({ cwd: link, env: {} });
  assert.equal(a.name, b.name);
  if (process.platform === 'win32') {
    const c = resolveIdentity({ cwd: real.toUpperCase(), env: {} });
    assert.equal(a.name, c.name, 'upper-cased path on Windows');
  }
});

test('PST_NAME overrides the name', (t) => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'pst-id-'));
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  execFileSync('git', ['init', '-q'], { cwd: base });
  assert.equal(resolveIdentity({ cwd: base, env: { PST_NAME: 'pst_custom' } }).name, 'pst_custom');
});
