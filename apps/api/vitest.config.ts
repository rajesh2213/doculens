import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    include: ['src/**/*.test.ts'],
    setupFiles: ['src/test/setup.ts'],
    // Shared test DB truncate helpers are not safe across parallel files.
    fileParallelism: false,
    pool: 'forks',
    poolOptions: {
      forks: {
        singleFork: true,
      },
    },
    // HNSW/pgvector truncate + integration flows can exceed Vitest defaults.
    testTimeout: 20_000,
    hookTimeout: 30_000,
  },
});
