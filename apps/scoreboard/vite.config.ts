import { defineConfig } from 'vite';
import preact from '@preact/preset-vite';

export default defineConfig({
  plugins: [preact()],
  server: { port: 5180, strictPort: true, proxy: { '/api': 'http://localhost:3000' } },
  test: { include: ['test/**/*.test.ts'] },
});
