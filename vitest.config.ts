import { defineConfig } from 'vitest/config';
export default defineConfig({
  test: { environment: 'node', include: ['src/**/*.test.ts', 'modules/**/*.test.ts', 'server/**/*.test.ts'] }
});
