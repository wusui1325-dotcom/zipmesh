import { defineConfig } from 'vite';

export default defineConfig({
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
