import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    // Each worker gets its own database: pst made perWorker (4) of them.
    setupFiles: ['parallel-safe-tests/vitest'],
    maxWorkers: 4,
  },
});
