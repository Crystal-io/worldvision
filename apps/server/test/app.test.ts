import { describe, it, expect } from 'vitest';
import { buildApp } from '../src/app.js';
import { deviceHash } from '../src/device-hash.js';
import { loadConfig } from '../src/config.js';
import { MemoryBallotStore } from '../src/ballots/memory-store.js';

const stub = { store: new MemoryBallotStore(null, new Map()), verifyChallenge: async () => true, deviceHashSecret: 'test-secret' };

describe('app', () => {
  it('health', async () => {
    const app = buildApp({ ...stub, checkDb: async () => true });
    const r = await app.inject({ url: '/api/health' });
    expect(r.statusCode).toBe(200);
    expect(r.json()).toEqual({ status: 'ok' });
  });
  it('ready: 503 когда БД недоступна', async () => {
    const app = buildApp({ ...stub, checkDb: async () => { throw new Error('down'); } });
    expect((await app.inject({ url: '/api/ready' })).statusCode).toBe(503);
  });
});

describe('device hash', () => {
  it('стабилен и зависит от секрета', () => {
    expect(deviceHash('secret-1', 'abc')).toBe(deviceHash('secret-1', 'abc'));
    expect(deviceHash('secret-1', 'abc')).not.toBe(deviceHash('secret-2', 'abc'));
  });
});

describe('config', () => {
  it('требует DATABASE_URL и секрет', () => {
    expect(() => loadConfig({})).toThrow();
    expect(loadConfig({ DATABASE_URL: 'postgres://x', DEVICE_HASH_SECRET: 'long-enough', TURNSTILE_SECRET: 't' }).port).toBe(3000);
  });
});
