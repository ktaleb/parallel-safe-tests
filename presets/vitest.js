// Vitest setup file: point each worker at its own database.
//   test: { setupFiles: ['parallel-safe-tests/vitest'], maxWorkers: <perWorker> }
// With postgres.perWorker 0 this does nothing: every worker shares the
// checkout's one database, which `pst exec` already exported.
import { workerEnv } from '../src/worker-env.js';

const vars = workerEnv(process.env.VITEST_POOL_ID);
if (vars) Object.assign(process.env, vars);
