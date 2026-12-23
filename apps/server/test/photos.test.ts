import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import { MemoryBallotStore } from '../src/ballots/memory-store.js';
import { AuthService } from '../src/auth/service.js';
import { MemoryAuthStore } from '../src/auth/memory-store.js';
import { hashPassword, totpCode, totpStep } from '../src/auth/crypto.js';
import { MAX_PHOTO_BYTES, photoExt } from '../src/admin/photos.js';
import { loadConfig } from '../src/config.js';
import type { Role } from '../src/auth/types.js';

const SECRET = 'JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP';
const dirs: string[] = [];
afterAll(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }); });

/** Минимальные «настоящие» файлы: важны первые байты, их и проверяет сервер. */
const jpeg = (bytes = 64) => Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(bytes)]);
const png = () => Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(32)]);
const webp = () => Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(4), Buffer.from('WEBP'), Buffer.alloc(16)]);

async function setup() {
  const dir = mkdtempSync(join(tmpdir(), 'wv-photos-'));
  dirs.push(dir);
  const store = new MemoryAuthStore();
  const users: Record<string, Role[]> = { adm: ['admin'], dir: ['director'] };
  for (const [u, roles] of Object.entries(users)) await store.createUser({ username: u, passwordHash: await hashPassword('pw-pw-pw'), totpSecret: SECRET, roles });
  const auth = new AuthService({ store, cookieSecure: false });
  const app = buildApp({
    store: new MemoryBallotStore() as any, verifyChallenge: async () => true, deviceHashSecret: 'secret-secret',
    limits: {} as any, checkDb: async () => true, auth, photoDir: dir,
  });
  const cookies: Record<string, string> = {};
  for (const u of Object.keys(users)) {
    const r = await app.inject({ method: 'POST', url: '/api/auth/login', payload: { username: u, password: 'pw-pw-pw', code: totpCode(SECRET, totpStep(Date.now())) } });
    cookies[u] = String(r.headers['set-cookie']).split(';')[0]!;
  }
  const upload = (as: string | null, body: Buffer | string, type: string) =>
    app.inject({ method: 'POST', url: '/api/admin/photos', headers: { ...(as ? { cookie: cookies[as]! } : {}), 'content-type': type }, payload: body as any });
  return { app, dir, upload };
}

describe('проверка содержимого файла', () => {
  it('тип должен совпадать с первыми байтами', () => {
    expect(photoExt('image/jpeg', jpeg())).toBe('jpg');
    expect(photoExt('image/png', png())).toBe('png');
    expect(photoExt('image/webp', webp())).toBe('webp');
    expect(photoExt('image/png', jpeg())).toBe(null);            // подменили заголовок
    expect(photoExt('image/webp', Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(20)]))).toBe(null); // RIFF, но не WEBP
    expect(photoExt('image/svg+xml', jpeg())).toBe(null);        // svg не принимаем: это скрипт
    expect(photoExt('image/jpeg', Buffer.from([0xff, 0xd8]))).toBe(null);
  });
});

describe('POST /api/admin/photos', () => {
  it('загружает фото, кладёт файл в каталог и сразу отдаёт его по /photos/', async () => {
    const { app, dir, upload } = await setup();
    const body = jpeg();
    const r = await upload('adm', body, 'image/jpeg');
    expect(r.statusCode).toBe(201);
    const { photoKey, url, bytes } = r.json();
    expect(photoKey).toMatch(/^[0-9a-f-]{36}\.jpg$/);
    expect(url).toBe(`/photos/${photoKey}`);
    expect(bytes).toBe(body.length);
    expect(readdirSync(dir)).toEqual([photoKey]);
    expect(readFileSync(join(dir, photoKey)).equals(body)).toBe(true);
    const got = await app.inject({ url });
    expect(got.statusCode).toBe(200);
    expect(got.rawPayload.equals(body)).toBe(true);
  });

  it('каждая загрузка — свой ключ: имя исходного файла наружу не попадает', async () => {
    const { upload } = await setup();
    const a = (await upload('adm', jpeg(), 'image/jpeg')).json().photoKey;
    const b = (await upload('adm', jpeg(), 'image/jpeg')).json().photoKey;
    expect(a).not.toBe(b);
  });

  it('грузить может только admin', async () => {
    const { upload } = await setup();
    expect((await upload('dir', jpeg(), 'image/jpeg')).statusCode).toBe(403);
    expect((await upload(null, jpeg(), 'image/jpeg')).statusCode).toBe(401);
  });

  it('чужой тип — 415, пустое тело — 422, слишком большой файл — 413', async () => {
    const { upload, dir } = await setup();
    expect((await upload('adm', '<svg/>', 'image/svg+xml')).statusCode).toBe(415);
    expect((await upload('adm', Buffer.concat([Buffer.from('%PDF'), Buffer.alloc(32)]), 'image/png')).statusCode).toBe(415);
    expect((await upload('adm', Buffer.alloc(0), 'image/jpeg')).statusCode).toBe(422);
    expect((await upload('adm', jpeg(MAX_PHOTO_BYTES), 'image/jpeg')).statusCode).toBe(413);
    expect(readdirSync(dir)).toEqual([]); // ничего не сохранилось
  });

  it('без PHOTO_DIR загрузки нет', async () => {
    const app = buildApp({
      store: new MemoryBallotStore() as any, verifyChallenge: async () => true, deviceHashSecret: 'secret-secret',
      limits: {} as any, checkDb: async () => true,
    });
    expect((await app.inject({ method: 'POST', url: '/api/admin/photos' })).statusCode).toBe(404);
  });
});

describe('config: каталог фото', () => {
  const base = { DATABASE_URL: 'postgres://x', DEVICE_HASH_SECRET: 'long-enough', TURNSTILE_SECRET: 't' };
  it('при PHOTO_DIR база фото по умолчанию — /photos, внешняя база её перекрывает', () => {
    expect(loadConfig(base).photoBaseUrl).toBe(undefined);
    expect(loadConfig({ ...base, PHOTO_DIR: '/data/photos' }).photoBaseUrl).toBe('/photos');
    expect(loadConfig({ ...base, PHOTO_DIR: '/data/photos', PHOTO_BASE_URL: 'https://cdn' }).photoBaseUrl).toBe('https://cdn');
  });
});
