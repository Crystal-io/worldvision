import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildApp } from '../src/app.js';
import { MemoryBallotStore } from '../src/ballots/memory-store.js';

let dir: string;
const app = () => buildApp({
  store: new MemoryBallotStore() as any, verifyChallenge: async () => true, deviceHashSecret: 'secret-secret',
  limits: { ip: { allow: () => true }, device: { allow: () => true } } as any,
  checkDb: async () => true, staticDir: dir,
});

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'wv-static-'));
  for (const [sub, body] of [['voter', 'ЗРИТЕЛЬ'], ['board', 'ТАБЛО'], ['admin', 'ПУЛЬТ']]) {
    mkdirSync(join(dir, sub!, 'assets'), { recursive: true });
    writeFileSync(join(dir, sub!, 'index.html'), `<!doctype html><title>${body}</title>`);
    writeFileSync(join(dir, sub!, 'assets', 'app.js'), 'console.log(1)');
  }
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe('статика трёх приложений из одного процесса', () => {
  it('зритель в корне, табло на /board/, пульт на /admin/', async () => {
    const a = app();
    expect((await a.inject({ method: 'GET', url: '/' })).body).toContain('ЗРИТЕЛЬ');
    expect((await a.inject({ method: 'GET', url: '/board/' })).body).toContain('ТАБЛО');
    expect((await a.inject({ method: 'GET', url: '/admin/' })).body).toContain('ПУЛЬТ');
  });
  it('без завершающего слеша — редирект, иначе ассеты ушли бы в корень', async () => {
    const a = app();
    for (const [from, to] of [['/board', '/board/'], ['/admin', '/admin/']]) {
      const r = await a.inject({ method: 'GET', url: from! });
      expect(r.statusCode).toBe(301);
      expect(r.headers.location).toBe(to);
    }
  });
  it('index.html не кэшируется, ассеты кэшируются навсегда', async () => {
    const a = app();
    expect((await a.inject({ method: 'GET', url: '/' })).headers['cache-control']).toBe('no-cache');
    expect((await a.inject({ method: 'GET', url: '/board/assets/app.js' })).headers['cache-control']).toContain('immutable');
  });
  it('API не перекрыт статикой', async () => {
    expect((await app().inject({ method: 'GET', url: '/api/health' })).json()).toEqual({ status: 'ok' });
  });
  it('без staticDir статика не отдаётся', async () => {
    const bare = buildApp({
      store: new MemoryBallotStore() as any, verifyChallenge: async () => true, deviceHashSecret: 'secret-secret',
      limits: { ip: { allow: () => true }, device: { allow: () => true } } as any, checkDb: async () => true,
    });
    expect((await bare.inject({ method: 'GET', url: '/' })).statusCode).toBe(404);
    expect((await bare.inject({ method: 'GET', url: '/board' })).statusCode).toBe(404);
  });
});
