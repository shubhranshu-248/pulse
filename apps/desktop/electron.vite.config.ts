import { resolve } from 'node:path';
import { defineConfig } from 'electron-vite';
import react from '@vitejs/plugin-react';

// COOP + COEP make the renderer cross-origin isolated, which SharedArrayBuffer needs (audio ring buffer, P2).
// Production serves the same headers from the app:// protocol (src/main/protocol.ts).
const isolationHeaders = {
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Embedder-Policy': 'require-corp',
  'Cross-Origin-Resource-Policy': 'same-origin',
};

export default defineConfig({
  // Workspace packages are TypeScript source: bundle them (and zod) into main instead of require()-ing them.
  main: { build: { outDir: 'out/main', externalizeDeps: { exclude: ['@pulse/studio', 'zod'] } } },
  preload: { build: { outDir: 'out/preload' } },
  renderer: {
    root: resolve(__dirname, 'src/renderer'),
    build: {
      outDir: resolve(__dirname, 'out/renderer'),
      rollupOptions: { input: resolve(__dirname, 'src/renderer/index.html') },
    },
    server: { headers: isolationHeaders },
    preview: { headers: isolationHeaders },
    plugins: [react()],
    // Module workers (live analysis, offline analysis) and the capture AudioWorklet (ES module).
    worker: { format: 'es' },
  },
});
