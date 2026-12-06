// Jest setup file: point each worker at its own database.
//   setupFiles: ['parallel-safe-tests/jest'], maxWorkers: <perWorker>
// CommonJS, because Jest loads setupFiles with require. Kept in step with
// src/worker-env.js (tested against it).
'use strict';

function workerEnv(workerId, env) {
  if (env.PST_ACTIVE !== '1' || !env.PST_WORKER_ENV) return null;
  const n = Number(workerId);
  if (!Number.isInteger(n) || n < 1) throw new Error(`parallel-safe-tests: worker id "${workerId}" is not a positive integer`);
  const vars = JSON.parse(env.PST_WORKER_ENV)[String(n)];
  if (!vars) {
    throw new Error(
      `parallel-safe-tests: test worker ${n} has no database: pst made ${env.PST_WORKERS} (postgres.perWorker). `
      + `Limit the runner to ${env.PST_WORKERS} workers, or raise postgres.perWorker.`,
    );
  }
  return vars;
}

const vars = workerEnv(process.env.JEST_WORKER_ID, process.env);
if (vars) Object.assign(process.env, vars);
module.exports = { workerEnv };
