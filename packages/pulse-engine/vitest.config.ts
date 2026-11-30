import { defineConfig } from 'vitest/config';
// Whole-song analyses take ~0.2-2 s each; CI runners share CPU with other packages' tests.
export default defineConfig({ test: { include: ['src/**/*.test.ts'], testTimeout: 60_000 } });
