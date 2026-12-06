// The safety rule "only src/ddl.js issues DDL", enforced: fail the build if
// any other shipped file contains a CREATE/DROP/ALTER/TRUNCATE statement.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const DDL = /\b(CREATE|DROP|ALTER|TRUNCATE)\s+(DATABASE|TABLE|SCHEMA|ROLE|USER|INDEX|VIEW|EXTENSION|FUNCTION|TRIGGER|SEQUENCE|TYPE|OWNED)\b|\bTRUNCATE\s+[a-z_"]/i;

function files(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(path.join(dir, e.name)) : [path.join(dir, e.name)]));
}

// Every SQL text handed to a client: the first argument of each .query( call.
const QUERY = /\.query\(\s*(`[^`]*`|'(?:[^'\\]|\\.)*'|"(?:[^"\\]|\\.)*"|[^,)]+)/g;

test('no shipped file but src/ddl.js sends DDL, or sends SQL that is not a literal', () => {
  const shipped = ['src', 'bin', 'presets'].flatMap((d) => files(path.join(root, d))).filter((f) => /\.(c|m)?js$/.test(f));
  assert.ok(shipped.length > 10, 'found the sources');
  const offenders = [];
  let queries = 0;
  for (const f of shipped) {
    const rel = path.relative(root, f).replace(/\\/g, '/');
    if (rel === 'src/ddl.js') continue;
    for (const m of fs.readFileSync(f, 'utf8').matchAll(QUERY)) {
      queries++;
      const arg = m[1].trim();
      if (!/^[`'"]/.test(arg)) offenders.push(`${rel}: SQL built from a variable: .query(${arg}`);
      else if (DDL.test(arg)) offenders.push(`${rel}: ${arg.slice(0, 80)}`);
    }
  }
  assert.ok(queries > 20, `found the queries (${queries})`);
  assert.deepEqual(offenders, []);
});

test('the scan itself catches DDL', () => {
  for (const s of ['DROP DATABASE x', 'create table t', 'TRUNCATE items', 'ALTER DATABASE x RENAME']) assert.ok(DDL.test(s), s);
  assert.equal(DDL.test('the connection was dropped'), false);
});

test('ddl() refuses unmanaged names before sending anything', async () => {
  const { ddl } = await import('../../src/ddl.js');
  const sent = [];
  const client = { query: (q) => { sent.push(q); return Promise.resolve({}); } };
  for (const name of ['postgres', 'template1', 'app_test', 'pst_x"; DROP DATABASE postgres; --']) {
    await assert.rejects(() => ddl(client, 'dropDatabase', { name }));
  }
  await assert.rejects(() => ddl(client, 'createDatabase', { name: 'pst_ok', from: 'postgres' }));
  assert.deepEqual(sent, []);
  await ddl(client, 'dropDatabase', { name: 'pst_ok' });
  assert.deepEqual(sent, ['DROP DATABASE IF EXISTS "pst_ok" WITH (FORCE)']);
});
