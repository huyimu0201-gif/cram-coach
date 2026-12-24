import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import path from 'node:path';

const backendPort = process.env.CRAM_COACH_PORT || '8765';
const backendTarget = `http://127.0.0.1:${backendPort}`;

export default defineConfig({
  base: '/',
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: {
      '@': path.resolve(__dirname, 'src'),
    },
  },
  server: {
    host: '127.0.0.1',
    port: 5173,
    proxy: {
      '/api': {
        target: backendTarget,
        changeOrigin: true,
        headers: {
          Origin: backendTarget,
        },
      },
      '/events': {
        target: backendTarget,
        changeOrigin: true,
        headers: {
          Origin: backendTarget,
        },
      },
      '/export': {
        target: backendTarget,
        changeOrigin: true,
        headers: {
          Origin: backendTarget,
        },
      },
    },
  },
  build: {
    outDir: path.resolve(__dirname, '../cram_coach/static'),
    emptyOutDir: true,
    assetsInlineLimit: 0,
    sourcemap: false,
    rollupOptions: {
      output: {
        manualChunks: {
          motion: ['motion'],
          flow: ['@xyflow/react'],
          katex: ['katex'],
        },
      },
    },
  },
});
