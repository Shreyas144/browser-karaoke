/// <reference types="vitest/config" />
import { defineConfig } from 'vite';

// Cross-origin isolation lets onnxruntime-web use WASM threads (SharedArrayBuffer).
// The dev server sends the headers itself. GitHub Pages cannot, so production
// relies on public/coi-serviceworker.min.js, which injects them from a service
// worker. `vite preview` deliberately does NOT send them, so it exercises the
// same service-worker path as GitHub Pages.
const isolationHeaders = {
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Embedder-Policy': 'require-corp',
};

export default defineConfig({
  // Relative base: works at https://<user>.github.io/<repo>/ without hard-coding the repo name.
  base: './',
  // unblend spawns workers via `new URL('./workers/*.js', import.meta.url)`;
  // pre-bundling would break those URLs (documented in unblend's README).
  optimizeDeps: { exclude: ['unblend', 'onnxruntime-web'] },
  worker: { format: 'es' },
  server: { headers: isolationHeaders },
  build: {
    target: 'es2022',
    // ORT's .wasm (~26 MB) is expected to be large.
    chunkSizeWarningLimit: 2048,
  },
  test: {
    include: ['tests/unit/**/*.test.ts'],
  },
});
