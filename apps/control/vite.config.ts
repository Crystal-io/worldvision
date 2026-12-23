import { defineConfig } from 'vite';
import preact from '@preact/preset-vite';

export default defineConfig({
  // Сервер отдаёт это приложение по /admin/ (ARCHITECTURE §2), поэтому ассеты адресуются от него.
  base: '/admin/',
  plugins: [preact()],
  server: { port: 5181, strictPort: true, proxy: { '/api': 'http://localhost:3000' } },
  test: { include: ['test/**/*.test.ts'] },
});
