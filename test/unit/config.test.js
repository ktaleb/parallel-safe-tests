import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expandGlobs, globToRegExp, loadConfig, normalizeConfig, renderTemplate } from '../../src/config.js';

const pg = { url: 'postgresql://u:p@localhost/postgres', preset: 'prisma' };

test('presets fill migrate and migrations', () => {
  const c = normalizeConfig({ postgres: pg });
  assert.equal(c.postgres.migrate, 'npx prisma migrate deploy');
  assert.deepEqual(c.env, { DATABASE_URL: '{pg.url}' });
  assert.equal(c.redis, null);
});

test('missing or bad fields are refused with the field named', () => {
  assert.throws(() => normalizeConfig({ postgres: { url: 'postgresql://x/y' } }), /postgres.migrate/);
  assert.throws(() => normalizeConfig({ postgres: { ...pg, perWorker: 99 } }), /perWorker/);
  assert.throws(() => normalizeConfig({ postgres: { ...pg, extras: { 'Bad-Name': 'empty' } } }), /extras key/);
  assert.throws(() => normalizeConfig({ postgres: pg, env: { X: '{redis.url}' } }), /Redis is off/);
  assert.throws(() => normalizeConfig({ postgres: pg, env: { X: '{pg.nope}' } }), /unknown placeholder/);
  assert.throws(() => normalizeConfig({ postgres: { ...pg, perWorker: 4 }, redis: { url: 'redis://localhost', blockSize: 2 } }), /blockSize/);
});

test('${VAR} expands from the environment, then env files; an unset one is an error', () => {
  const c = normalizeConfig({ postgres: { ...pg, url: '${DIRECT_URL}' } }, {}, { DIRECT_URL: 'postgresql://a@h/db' });
  assert.equal(c.postgres.url, 'postgresql://a@h/db');
  const d = normalizeConfig({ postgres: { ...pg, url: '${DIRECT_URL}' } }, { DIRECT_URL: 'postgresql://env@h/db' }, { DIRECT_URL: 'postgresql://file@h/db' });
  assert.equal(d.postgres.url, 'postgresql://env@h/db');
  assert.throws(() => normalizeConfig({ postgres: { ...pg, url: '${NOPE}' } }), /NOPE/);
});

test('env overrides: PST_POSTGRES_URL, PST_REDIS_URL=off, PST_WAIT_TIMEOUT', () => {
  const c = normalizeConfig({ postgres: pg, redis: { url: 'redis://localhost:6379/5' } }, { PST_POSTGRES_URL: 'postgresql://o@h/x', PST_WAIT_TIMEOUT: '0' });
  assert.equal(c.postgres.url, 'postgresql://o@h/x');
  assert.equal(c.redis.url, 'redis://localhost:6379', 'the db index is stripped: pst picks it');
  assert.equal(c.waitTimeoutSeconds, 0);
  assert.equal(normalizeConfig({ postgres: pg, redis: { url: 'redis://localhost' } }, { PST_REDIS_URL: 'off' }).redis, null);
});

test('templates render per database and per extra', () => {
  const v = { pgUrl: (db) => `postgresql://h/${db}`, db: 'pst_a', extras: { shadow: 'pst_a_shadow' }, redisUrl: 'redis://h/3', redisDb: 3 };
  assert.equal(renderTemplate('{pg.url}|{pg.db}|{pg.url:shadow}|{redis.url}|{redis.db}', v), 'postgresql://h/pst_a|pst_a|postgresql://h/pst_a_shadow|redis://h/3|3');
});

test('globs', () => {
  assert.ok(globToRegExp('prisma/migrations/**').test('prisma/migrations/2024/m.sql'));
  assert.ok(globToRegExp('migrations/*.sql').test('migrations/1.sql'));
  assert.equal(globToRegExp('migrations/*.sql').test('migrations/a/1.sql'), false);
  assert.ok(globToRegExp('**/schema.prisma').test('schema.prisma'));
});

test('expandGlobs lists sorted relative paths and skips node_modules', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pst-cfg-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  for (const f of ['m/2.sql', 'm/1.sql', 'm/sub/3.sql', 'm/node_modules/x.sql']) {
    fs.mkdirSync(path.dirname(path.join(root, f)), { recursive: true });
    fs.writeFileSync(path.join(root, f), '');
  }
  assert.deepEqual(expandGlobs(root, ['m/**']), ['m/1.sql', 'm/2.sql', 'm/sub/3.sql']);
});

test('loadConfig explains a missing file', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pst-cfg-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  assert.throws(() => loadConfig(root, {}), (e) => e.code === 'NO_CONFIG' && /init/.test(e.hint));
});
