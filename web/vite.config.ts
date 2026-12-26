import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import path from 'node:path';
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';

const backendPort = process.env.NAIWA_COACH_PORT || process.env.CRAM_COACH_PORT || '8765';
const backendTarget = `http://127.0.0.1:${backendPort}`;

export default defineConfig({
  base: '/',
  plugins: [react(), tailwindcss(), {
    name: 'naiwa-coach-offline-shell',
    apply: 'build',
    writeBundle({ dir }, bundle) {
      // Include lazy chunks on the first install, before the device goes offline.
      const files = Object.keys(bundle).filter(name => /\.(js|css)$/.test(name)).sort().map(name => '/' + name);
      const mathFiles = ['vendor/katex/katex.min.css', ...readdirSync(path.join(dir!, 'vendor/katex/fonts'))
        .filter(name => name.endsWith('.woff2')).sort().map(name => 'vendor/katex/fonts/' + name)];
      files.push(...mathFiles.map(name => '/' + name));
      const worker = path.join(dir!, 'sw.js');
      const source = readFileSync(worker, 'utf8').replace('/* chunks */', JSON.stringify(files).slice(1, -1));
      const version = createHash('sha256').update(source);
      for (const name of ['index.html', 'manifest.webmanifest', 'theme.js', 'markdown.js', 'assets/app-icon.png', 'assets/app-icon-192.png', ...mathFiles]) {
        version.update(readFileSync(path.join(dir!, name)));
      }
      writeFileSync(worker, source.replace('SHELL_VERSION', version.digest('hex').slice(0, 16)));
    },
  }],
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
      '/upload': {
        target: backendTarget,
        changeOrigin: true,
        headers: {
          Origin: backendTarget,
        },
      },
      '/media': {
        target: backendTarget,
        changeOrigin: true,
        headers: {
          Origin: backendTarget,
        },
      },
      '/restore': {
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
        entryFileNames: 'assets/[name]-[hash].js',
        chunkFileNames: 'assets/[name]-[hash].js',
        assetFileNames: 'assets/[name]-[hash].[ext]',
        onlyExplicitManualChunks: true,
        manualChunks(id) {
          const pkg = id.split('/node_modules/').pop();
          if (!pkg || pkg === id) return;
          if (/^(react|react-dom|scheduler)\//.test(pkg)) return 'react-vendor';
          if (pkg.startsWith('lucide-react/')) return 'icons';
          if (pkg.startsWith('@floating-ui/')) return 'floating-ui';
          if (/^(motion|motion-dom|motion-utils|framer-motion)\//.test(pkg)) return 'motion';
          if (/^(react-day-picker|date-fns|@date-fns)\//.test(pkg)) return 'calendar';
          if (/^(@xyflow|d3-[^/]+|zustand)\//.test(pkg)) return 'flow';
          if (pkg.startsWith('katex/')) return 'katex';
          if (pkg.startsWith('@tanstack/')) return 'table';
          if (pkg.startsWith('@dnd-kit/')) return 'dnd';
          if (/^(cmdk|@radix-ui)\//.test(pkg)) return 'cmdk';
        },
      },
    },
  },
});
