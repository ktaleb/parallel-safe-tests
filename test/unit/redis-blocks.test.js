import test from 'node:test';
import assert from 'node:assert/strict';
import { checkRedisShape, redisBlocks, redisUrlFor } from '../../src/redis.js';

test('blocks skip reserved DBs', () => {
  assert.deepEqual(redisBlocks(16, 1, [0]).length, 15);
  assert.deepEqual(redisBlocks(16, 4, [0]), [[1, 2, 3, 4], [5, 6, 7, 8], [9, 10, 11, 12]]);
  assert.deepEqual(redisBlocks(8, 2, []), [[0, 1], [2, 3], [4, 5], [6, 7]]);
});

test('a cluster or a db0-only server is refused', () => {
  assert.throws(() => checkRedisShape({ cluster: true, databases: 1 }, { blockSize: 1, reserve: [0] }), /Cluster/);
  assert.throws(() => checkRedisShape({ cluster: false, databases: 1 }, { blockSize: 1, reserve: [0] }), /not one block/);
});

test('redisUrlFor sets the db index', () => {
  assert.equal(redisUrlFor('redis://:pw@h:6379', 7), 'redis://:pw@h:6379/7');
});
