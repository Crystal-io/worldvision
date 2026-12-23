import { existsSync } from 'node:fs';
import { join, sep } from 'node:path';
import fastifyStatic from '@fastify/static';
import type { FastifyInstance } from 'fastify';

/** Собранные фронтенды: зритель в корне, табло и пульт — по своим адресам (ARCHITECTURE §2). */
export const APPS = [
  { dir: 'voter', prefix: '/' },
  { dir: 'board', prefix: '/board/' },
  { dir: 'admin', prefix: '/admin/' },
] as const;

/**
 * Отдаёт статику трёх приложений из одного процесса: один домен, одна cookie пульта, CORS не нужен.
 * Без `staticDir` (разработка: каждое приложение на своём порту Vite) не делает ничего.
 */
export function registerStatic(app: FastifyInstance, staticDir: string | undefined): void {
  if (!staticDir) return;
  for (const { prefix } of APPS) {
    if (prefix === '/') continue;
    // /board → /board/: без слеша относительные пути ассетов ушли бы в корень.
    const bare = prefix.slice(0, -1);
    app.get(bare, (_req, reply) => reply.redirect(prefix, 301));
  }
  for (const { dir, prefix } of APPS) {
    const root = join(staticDir, dir);
    if (!existsSync(root)) {
      app.log.warn?.(`статика ${dir}: нет каталога ${root}`);
      continue;
    }
    app.register(fastifyStatic, {
      root,
      prefix,
      decorateReply: prefix === '/', // декоратор sendFile ставит только первая регистрация
      index: ['index.html'],
      redirect: true,                // /admin → /admin/, иначе относительные пути ведут в корень
      // Хэш в имени файла меняется при сборке, поэтому ассеты можно кэшировать надолго,
      // а index.html — нет: иначе зал получит старую версию после выката.
      maxAge: '1h',
      setHeaders: (res, path) => {
        if (path.endsWith('.html')) res.header('Cache-Control', 'no-cache');
        else if (path.includes(`${sep}assets${sep}`)) res.header('Cache-Control', 'public, max-age=31536000, immutable');
      },
    });
  }
}
