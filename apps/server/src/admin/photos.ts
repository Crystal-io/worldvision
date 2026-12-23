import { randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import fastifyStatic from '@fastify/static';
import type { FastifyInstance } from 'fastify';
import { requireRole } from '../auth/routes.js';
import type { AuthService } from '../auth/service.js';

/** Что принимаем: только растровые форматы, которые умеет и зритель, и табло. */
const TYPES = [
  { mime: 'image/jpeg', ext: 'jpg', magic: [0xff, 0xd8, 0xff] },
  { mime: 'image/png', ext: 'png', magic: [0x89, 0x50, 0x4e, 0x47] },
  { mime: 'image/webp', ext: 'webp', magic: [0x52, 0x49, 0x46, 0x46] }, // RIFF; дальше проверяем WEBP
] as const;

export const PHOTO_MIME = TYPES.map((t) => t.mime);
export const MAX_PHOTO_BYTES = 5 * 1024 * 1024;

/** Содержимое соответствует заявленному типу? Расширение в имени файла — не доказательство. */
export function photoExt(mime: string, body: Buffer): string | null {
  const t = TYPES.find((x) => x.mime === mime);
  if (!t) return null;
  if (body.length < 16) return null;
  if (!t.magic.every((b, i) => body[i] === b)) return null;
  if (t.mime === 'image/webp' && body.subarray(8, 12).toString('latin1') !== 'WEBP') return null;
  return t.ext;
}

export interface PhotoDeps {
  auth: AuthService;
  /** Каталог для загруженных фотографий. Без него загрузка не работает. */
  dir: string;
  /** Префикс, по которому сервер отдаёт этот каталог; совпадает с базой фото. */
  prefix?: string;
}

/**
 * Загрузка фотографий участников (CN-01: показываем только при согласии, но хранить
 * можно заранее). Тело запроса — сам файл: multipart ради одного поля не нужен.
 * Имя на диске случайное: имя исходного файла — тоже персональные данные.
 */
export function registerPhotos(app: FastifyInstance, d: PhotoDeps): void {
  const prefix = d.prefix ?? '/photos/';
  mkdirSync(d.dir, { recursive: true }); // каталог нужен уже при регистрации статики
  app.addContentTypeParser(PHOTO_MIME, { parseAs: 'buffer', bodyLimit: MAX_PHOTO_BYTES }, (_req, body, done) => done(null, body));

  app.post('/api/admin/photos', { preHandler: requireRole(d.auth, 'admin'), bodyLimit: MAX_PHOTO_BYTES }, async (req, reply) => {
    const mime = (req.headers['content-type'] ?? '').split(';')[0]!.trim();
    const body = req.body;
    if (!Buffer.isBuffer(body) || body.length === 0) {
      return reply.code(422).send({ code: 'validation', message: 'Нужен файл: JPEG, PNG или WebP до 5 МБ' });
    }
    const ext = photoExt(mime, body);
    if (!ext) return reply.code(415).send({ code: 'unsupported_type', message: 'Поддерживаются JPEG, PNG и WebP' });
    const key = `${randomUUID()}.${ext}`;
    await writeFile(join(d.dir, key), body, { flag: 'wx' });
    req.log?.info?.({ actor: req.staff!.username, key }, 'фото загружено');
    return reply.code(201).send({ photoKey: key, url: `${prefix}${key}`, bytes: body.length });
  });

  app.register(fastifyStatic, {
    root: d.dir,
    prefix,
    decorateReply: false,
    index: false,
    maxAge: '1h', // ключ случайный, но фото можно заменить: надолго не кэшируем
  });
}
