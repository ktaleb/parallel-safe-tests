import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { templateKey } from '../../src/template.js';

function dir(t, files) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pst-key-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  for (const [f, c] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(root, f)), { recursive: true }); fs.writeFileSync(path.join(root, f), c); }
  return root;
}
const k = (root, over = {}) => templateKey({ root, migrations: ['m/**'], migrate: 'm', serverMajor: 17, ...over }).key;

test('the key changes with migrations, command, server major and pst major', (t) => {
  const a = dir(t, { 'm/1.sql': 'create x' });
  const base = k(a);
  assert.notEqual(k(dir(t, { 'm/1.sql': 'create y' })), base);
  assert.notEqual(k(dir(t, { 'm/1.sql': 'create x', 'm/2.sql': '' })), base);
  assert.notEqual(k(dir(t, { 'm/2.sql': 'create x' })), base, 'a rename');
  assert.notEqual(k(a, { migrate: 'other' }), base);
  assert.notEqual(k(a, { serverMajor: 16 }), base);
  assert.notEqual(k(a, { pstMajor: 99 }), base);
});

test('CRLF and LF checkouts of the same migrations share a key', (t) => {
  assert.equal(k(dir(t, { 'm/1.sql': 'a\r\nb\r\n' })), k(dir(t, { 'm/1.sql': 'a\nb\n' })));
});
