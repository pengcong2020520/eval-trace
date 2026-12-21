import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { fileURLToPath } from 'node:url';

const target = 'http://127.0.0.1:4317';
const paths = ['/api/', '/v1/', '/auth/', '/events', '/health', '/sessions', '/state', '/tasks/', '/messages',
  '/workspace', '/preview', '/demo-scenario', '/usage', '/workbench', '/admin/'];

export default defineConfig({
  root: fileURLToPath(new URL('.', import.meta.url)),
  plugins: [react()],
  server: {
    host: '127.0.0.1',
    proxy: Object.fromEntries(paths.map(path => [path, { target }])),
  },
  build: {
    outDir: '../app/web/dist',
    emptyOutDir: true,
    target: 'es2022',
    assetsInlineLimit: 0,
    manifest: true,
    cssCodeSplit: true,
    sourcemap: false,
  },
});
