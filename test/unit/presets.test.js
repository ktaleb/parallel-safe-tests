import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { workerEnv } from '../../src/worker-env.js';

const jest = createRequire(import.meta.url)('../../presets/jest.cjs');
const env = { PST_ACTIVE: '1', PST_WORKERS: '2', PST_WORKER_ENV: JSON.stringify({ 1: { DATABASE_URL: 'a' }, 2: { DATABASE_URL: 'b' } }) };

for (const [name, fn] of [['src/worker-env', workerEnv], ['presets/jest.cjs', jest.workerEnv]]) {
  test(`${name}: worker n gets its env; past N is refused; outside pst does nothing`, () => {
    assert.deepEqual(fn('2', env), { DATABASE_URL: 'b' });
    assert.throws(() => fn('3', env), /worker 3 has no database: pst made 2/);
    assert.equal(fn('1', {}), null);
    assert.equal(fn('1', { PST_ACTIVE: '1' }), null);
  });
}
