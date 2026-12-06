module.exports = {
  // perWorker is 0 here: every Jest worker shares this worktree's one
  // database, so run in band. Set postgres.perWorker and use
  // setupFiles: ['parallel-safe-tests/jest'] to give each worker its own.
  maxWorkers: 1,
};
