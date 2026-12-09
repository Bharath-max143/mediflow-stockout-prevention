import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  test: {
    globals: true,
    environment: 'node',
    include: ['tests/**/*.test.{ts,tsx}'],
    testTimeout: 15_000,
    coverage: {
      provider: 'v8',
      reporter: ['text', 'json-summary'],
      include: [
        'server/ai/**/*.ts',
        'server/engines/**/*.ts',
        'server/middleware/**/*.ts',
        'server/routes/**/*.ts',
        'server/security/**/*.ts',
        'server/storage/**/*.ts',
        'server/store.ts',
        'server/tools.ts',
        'server/geminiAgents.ts',
        'server/app.ts',
      ],
      exclude: ['server/engines.ts'],
    },
  },
});
