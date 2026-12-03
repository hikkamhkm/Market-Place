import { defineConfig } from 'vite';

export default defineConfig({
  base: '/shop/',
  server: { port: 5174, proxy: { '/api': 'http://127.0.0.1:3000' } },
});
