import { defineConfig } from 'vite';
import fs from 'node:fs';
import path from 'node:path';

function stampServiceWorker() {
  return {
    name: 'stamp-service-worker',
    closeBundle() {
      const swPath = path.resolve('dist/sw.js');
      if (fs.existsSync(swPath)) {
        const version = Date.now().toString(36);
        const content = fs.readFileSync(swPath, 'utf-8').replace('__BUILD_VERSION__', version);
        fs.writeFileSync(swPath, content, 'utf-8');
      }
    },
  };
}

export default defineConfig({
  plugins: [stampServiceWorker()],
  build: {
    target: 'es2022',
    minify: 'esbuild',
    sourcemap: false,
    rollupOptions: {
      output: {
        manualChunks: {
          three: ['three'],
          fflate: ['fflate'],
        },
      },
    },
  },
  server: {
    port: 5173,
    host: true,
  },
});
