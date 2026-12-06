// The env one test worker should use, from what `pst exec` exported. Shared
// by the Vitest and Jest presets.

/**
 * @param {number|string|undefined} workerId 1-based worker id (VITEST_POOL_ID, JEST_WORKER_ID)
 * @returns {Record<string,string>|null} the variables to set, or null when there is nothing to do
 */
export function workerEnv(workerId, env = process.env) {
  if (env.PST_ACTIVE !== '1' || !env.PST_WORKER_ENV) return null;
  const n = Number(workerId);
  if (!Number.isInteger(n) || n < 1) {
    throw new Error(`parallel-safe-tests: worker id "${workerId}" is not a positive integer`);
  }
  const map = JSON.parse(env.PST_WORKER_ENV);
  const vars = map[String(n)];
  if (!vars) {
    throw new Error(
      `parallel-safe-tests: test worker ${n} has no database: pst made ${env.PST_WORKERS} (postgres.perWorker). `
      + `Limit the runner to ${env.PST_WORKERS} workers, or raise postgres.perWorker.`,
    );
  }
  return vars;
}
