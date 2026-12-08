import { defineConfig } from 'vite';

export default defineConfig({
  publicDir: 'public',
  worker: { format: 'es' },
  build: {
    outDir: '_site',
    emptyOutDir: true,
  },
});
