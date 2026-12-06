import test from 'node:test';
import assert from 'node:assert/strict';
import { appName } from '../../src/pg.js';

test('a long hostname is cut, never the kind (found on macOS CI)', () => {
  const host = 'Mac-1764999999999.some-very-long-runner-domain.example.internal';
  const db = appName(' db', { pid: 12345, host });
  const redis = appName(' redis-db', { pid: 12345, host });
  assert.ok(db.length <= 63 && redis.length <= 63);
  assert.ok(db.startsWith('pst 12345 db@'));
  assert.ok(redis.startsWith('pst 12345 redis-db@'));
  assert.notEqual(db, redis);
});
