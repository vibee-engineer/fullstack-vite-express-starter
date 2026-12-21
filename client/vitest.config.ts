import path from 'node:path';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vitest/config';

/**
 * Client test runner. jsdom + @testing-library/react. Aliases mirror
 * vite.config.ts so `@/...` and `@shared/...` resolve identically in tests
 * and in the dev server.
 */
export default defineConfig({
  plugins: [react()],
  resolve: {
    alias: {
      '@': path.resolve(import.meta.dirname, './src'),
      '@shared': path.resolve(import.meta.dirname, '../shared/src'),
    },
  },
  test: {
    environment: 'jsdom',
    globals: false,
    setupFiles: ['./src/test/setup.ts'],
    include: ['src/**/*.test.{ts,tsx}'],
    restoreMocks: true,
    // A test that imports '@/App' transforms the whole app tree on a cold cache:
    // 4.5-5.3 s here before Google sign-in, over vitest's 5 s default.
    testTimeout: 20_000,
  },
});
