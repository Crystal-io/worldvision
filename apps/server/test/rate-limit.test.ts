import { describe, it, expect } from 'vitest';
import { DEFAULT_LIMITS, SlidingWindowLimiter, createLimits } from '../src/rate-limit.js';
import { DEFAULT_SCORING } from '@worldvision/engine';
import { buildApp } from '../src/app.js';
import { MemoryBallotStore } from '../src/ballots/memory-store.js';

describe('SlidingWindowLimiter', () => {
  it('пропускает до лимита, затем отказывает с Retry-After', () => {
    let t = 0;
    const l = new SlidingWindowLimiter(3, 60_000, () => t);
    expect([1, 2, 3].map(() => l.check('k').allowed)).toEqual([true, true, true]);
    t = 10_000;
    const d = l.check('k');
    expect(d.allowed).toBe(false);
    expect(d.retryAfterSec).toBe(50);
  });
  it('окно скользит: после истечения снова можно', () => {
    let t = 0;
    const l = new SlidingWindowLimiter(1, 60_000, () => t);
    l.check('k');
    t = 59_999;
    expect(l.check('k').allowed).toBe(false);
    t = 60_001;
    expect(l.check('k').allowed).toBe(true);
  });
  it('отказы окно не продлевают', () => {
    let t = 0;
    const l = new SlidingWindowLimiter(1, 60_000, () => t);
    l.check('k');
    for (t = 1000; t < 59_000; t += 1000) l.check('k');
    t = 60_001;
    expect(l.check('k').allowed).toBe(true);
  });
  it('ключи независимы, память очищается', () => {
    let t = 0;
    const l = new SlidingWindowLimiter(1, 1000, () => t);
    for (let i = 0; i < 100; i++) expect(l.check(`k${i}`).allowed).toBe(true);
    expect(l.size).toBe(100);
    t = 5000;
    l.check('new');
    expect(l.size).toBe(1);
  });
});

describe('лимиты на POST /api/ballots', () => {
  const codes = ['AA', 'BB', 'CC', 'DD', 'EE'];
  const contestants = new Map(codes.map((c, i) => [c, `00000000-0000-4000-8000-00000000000${i}`]));
  const NOW = new Date('2026-12-23T20:00:00Z');
  const make = (settings = DEFAULT_LIMITS, trustCloudflare = false, trustProxy?: string) => {
    const store = new MemoryBallotStore({
      eventId: 'e', eventStatus: 'live', roundId: 'r', windowStatus: 'open', closedAt: null,
      scoring: DEFAULT_SCORING, graceSec: 5, showVotedCount: true,
    }, contestants);
    return buildApp({
      store, verifyChallenge: async () => true, deviceHashSecret: 'test-secret', now: () => NOW,
      checkDb: async () => true, limits: createLimits(settings, () => NOW.getTime()), trustCloudflare, trustProxy,
    });
  };
  let n = 0;
  const vote = (app: ReturnType<typeof make>, device: string, headers: Record<string, string> = {}, voteId?: string) =>
    app.inject({
      method: 'POST', url: '/api/ballots', headers: { 'x-device-id': device, 'x-turnstile-token': 't', ...headers },
      payload: { voteId: voteId ?? `00000000-0000-4000-8000-${String(++n).padStart(12, '0')}`, sentAt: NOW.toISOString(), picks: codes.map((code) => ({ code })) },
    });

  it('по устройству: после лимита 429 с Retry-After и кодом rate_limited', async () => {
    const app = make({ perIpPerMin: 100, perDevicePerMin: 3 });
    const id = '77777777-7777-4777-8777-777777777777';
    expect((await vote(app, 'device-0001', {}, id)).statusCode).toBe(201);
    expect((await vote(app, 'device-0001', {}, id)).statusCode).toBe(200); // повтор при обрыве укладывается в лимит
    expect((await vote(app, 'device-0001')).statusCode).toBe(409);
    const r = await vote(app, 'device-0001');
    expect(r.statusCode).toBe(429);
    expect(r.json()).toMatchObject({ code: 'rate_limited', details: { scope: 'device' } });
    expect(Number(r.headers['retry-after'])).toBeGreaterThan(0);
    expect((await vote(app, 'device-0002')).statusCode).toBe(201); // другое устройство не затронуто
  });

  it('по IP: лимит общий для разных устройств', async () => {
    const app = make({ perIpPerMin: 3, perDevicePerMin: 100 });
    for (let i = 0; i < 3; i++) expect((await vote(app, `device-000${i}`)).statusCode).toBe(201);
    const r = await vote(app, 'device-0009');
    expect(r.statusCode).toBe(429);
    expect(r.json().details.scope).toBe('ip');
  });

  it('за прокси: без trustProxy все делят адрес прокси, с ним — лимит у каждого свой', async () => {
    const s = { perIpPerMin: 1, perDevicePerMin: 100 };
    const blind = make(s);
    await vote(blind, 'device-0001', { 'x-forwarded-for': '203.0.113.1' });
    expect((await vote(blind, 'device-0002', { 'x-forwarded-for': '203.0.113.2' })).statusCode).toBe(429);

    const app = make(s, false, 'loopback');
    expect((await vote(app, 'device-0001', { 'x-forwarded-for': '203.0.113.1' })).statusCode).toBe(201);
    expect((await vote(app, 'device-0002', { 'x-forwarded-for': '203.0.113.2' })).statusCode).toBe(201);
    // подставленное клиентом начало списка не помогает: берётся то, что дописал свой прокси
    expect((await vote(app, 'device-0003', { 'x-forwarded-for': '9.9.9.9, 203.0.113.1' })).statusCode).toBe(429);
  });

  it('CF-Connecting-IP учитывается только при trustCloudflare', async () => {
    const strict = make({ perIpPerMin: 1, perDevicePerMin: 100 }, false);
    await vote(strict, 'device-0001', { 'cf-connecting-ip': '1.1.1.1' });
    expect((await vote(strict, 'device-0002', { 'cf-connecting-ip': '2.2.2.2' })).statusCode).toBe(429); // подделку заголовка игнорируем

    const cf = make({ perIpPerMin: 1, perDevicePerMin: 100 }, true);
    await vote(cf, 'device-0001', { 'cf-connecting-ip': '1.1.1.1' });
    expect((await vote(cf, 'device-0002', { 'cf-connecting-ip': '2.2.2.2' })).statusCode).toBe(201);
    expect((await vote(cf, 'device-0003', { 'cf-connecting-ip': '1.1.1.1' })).statusCode).toBe(429);
  });
});
