import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Writable, Readable } from 'node:stream';
import { init, proposal } from '../../src/init.js';

function project(t, files) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pst-init-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  for (const [f, c] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(root, f)), { recursive: true }); fs.writeFileSync(path.join(root, f), c); }
  return root;
}
const sink = () => { let s = ''; const w = new Writable({ write(c, _e, cb) { s += c; cb(); } }); w.text = () => s; return w; };

test('detects Vitest + Prisma and keeps the password out of the config', (t) => {
  const root = project(t, {
    'package.json': JSON.stringify({ scripts: { test: 'vitest run' }, devDependencies: { vitest: '1', prisma: '6' } }),
    'prisma/schema.prisma': '',
    '.env': 'DATABASE_URL=postgresql://u:secret@localhost:6432/app\nDIRECT_URL="postgresql://u:secret@localhost:5432/app"\nREDIS_URL=redis://localhost:6379\n',
  });
  const p = proposal(root);
  assert.equal(p.detected.runner, 'vitest');
  assert.equal(p.cfg.postgres.preset, 'prisma');
  assert.equal(p.cfg.postgres.url, '${DIRECT_URL}', 'the direct URL, by reference');
  assert.deepEqual(p.cfg.envFiles, ['.env']);
  assert.equal(p.cfg.env.REDIS_URL, '{redis.url}');
  assert.ok(!JSON.stringify(p.cfg).includes('secret'));
  assert.equal(p.cfg.allowHosts, undefined);
});

test('a non-loopback host is added to allowHosts, with a note', (t) => {
  const root = project(t, { 'package.json': '{}', 'knexfile.js': '', '.env.test': 'DATABASE_URL=postgresql://u@db:5432/x\n' });
  const p = proposal(root);
  assert.equal(p.cfg.postgres.preset, 'knex');
  assert.ok(p.cfg.allowHosts.includes('db'));
  assert.ok(p.notes.some((n) => n.includes('db is not loopback')));
});

test('without --yes and without a terminal, nothing is written; with --yes, only the config is', async (t) => {
  const root = project(t, { 'package.json': JSON.stringify({ scripts: { test: 'jest' }, devDependencies: { jest: '1' } }), 'drizzle.config.ts': '' });
  const before = fs.readFileSync(path.join(root, 'package.json'), 'utf8');
  const out = sink();
  const r1 = await init(root, { out, input: Readable.from([]) });
  assert.equal(r1.written, false);
  assert.equal(fs.existsSync(path.join(root, 'pst.config.json')), false);
  assert.match(out.text(), /\+ "test": "pst exec -- jest"/);
  const r2 = await init(root, { yes: true, out: sink() });
  assert.equal(r2.written, true);
  assert.equal(JSON.parse(fs.readFileSync(path.join(root, 'pst.config.json'), 'utf8')).postgres.preset, 'drizzle');
  assert.equal(fs.readFileSync(path.join(root, 'package.json'), 'utf8'), before, 'package.json untouched');
});
