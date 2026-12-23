import { defineConfig } from 'vite';
import preact from '@preact/preset-vite';

export default defineConfig({
  // Сервер отдаёт это приложение по /board/ (ARCHITECTURE §2), поэтому ассеты адресуются от него.
  base: '/board/',
  plugins: [preact()],
  server: { port: 5180, strictPort: true, proxy: { '/api': 'http://localhost:3000' } },
  test: { include: ['test/**/*.test.ts'] },
});
