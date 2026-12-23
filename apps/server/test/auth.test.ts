import { describe, it, expect } from 'vitest';
import { buildApp } from '../src/app.js';
import { MemoryBallotStore } from '../src/ballots/memory-store.js';
import { MemoryEventStore } from '../src/event/memory-store.js';
import { StreamHub } from '../src/stream/hub.js';
import { AuthService, SESSION_TTL_MS, parseCookie } from '../src/auth/service.js';
import { MemoryAuthStore } from '../src/auth/memory-store.js';
import { base32Decode, base32Encode, hashPassword, totpCode, totpStep, verifyPassword, verifyTotp } from '../src/auth/crypto.js';
import type { Role } from '../src/auth/types.js';
import type { EventView } from '../src/event/types.js';

const SECRET = 'JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP';

describe('TOTP и пароли', () => {
  it('вектор RFC 6238 (T=59 → …287082)', () => {
    const secret = base32Encode(Buffer.from('12345678901234567890'));
    expect(secret).toBe('GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ');
    expect(totpCode(secret, totpStep(59_000))).toBe('287082');
    expect(base32Decode(secret).toString()).toBe('12345678901234567890');
  });
  it('допуск ±1 шаг, одноразовость, формат', () => {
    const now = 1_000_000_000_000;
    const st = totpStep(now);
    expect(verifyTotp(SECRET, totpCode(SECRET, st), now, 0)).toBe(st);
    expect(verifyTotp(SECRET, totpCode(SECRET, st - 1), now, 0)).toBe(st - 1);
    expect(verifyTotp(SECRET, totpCode(SECRET, st + 2), now, 0)).toBeNull();
    expect(verifyTotp(SECRET, totpCode(SECRET, st), now, st)).toBeNull(); // уже использован
    expect(verifyTotp(SECRET, '12345', now, 0)).toBeNull();
    expect(verifyTotp(SECRET, 'abcdef', now, 0)).toBeNull();
  });
  it('пароль: верный, неверный, битый формат', async () => {
    const h = await hashPassword('Пароль-1');
    expect(h.startsWith('scrypt$')).toBe(true);
    expect(await verifyPassword('Пароль-1', h)).toBe(true);
    expect(await verifyPassword('пароль-1', h)).toBe(false);
    expect(await verifyPassword('x', 'garbage')).toBe(false);
    expect(await hashPassword('Пароль-1')).not.toBe(h); // соль разная
  });
  it('parseCookie', () => {
    expect(parseCookie('a=1; wv_session=abc; b=2', 'wv_session')).toBe('abc');
    expect(parseCookie(undefined, 'x')).toBeUndefined();
  });
});

const view: EventView = {
  eventId: 'e', name: 'T', eventStatus: 'live', roundId: 'r', windowStatus: 'not_open', opensAt: null, closesAt: null, config: {},
  contestants: [{ code: 'AA', country: 'XX', name: 'AA', photoKey: null, flag: null, order: 1, nameConsent: true, photoConsent: false }],
};

async function setup(roles: Record<string, Role[]> = { boss: ['director', 'admin', 'auditor'] }) {
  let t = 1_700_000_000_000;
  const clock = { advance: (ms: number) => { t += ms; } };
  const authStore = new MemoryAuthStore();
  for (const [username, r] of Object.entries(roles)) {
    await authStore.createUser({ username, passwordHash: await hashPassword('pw-pw-pw'), totpSecret: SECRET, roles: r });
  }
  const auth = new AuthService({ store: authStore, cookieSecure: true, now: () => t });
  const events = new MemoryEventStore(view);
  const app = buildApp({
    store: new MemoryBallotStore() as any, verifyChallenge: async () => true, deviceHashSecret: 'secret-secret', limits: {} as any,
    checkDb: async () => true, stream: new StreamHub({ events, viewRefreshMs: 1, refreshMs: 1, now: () => t }), control: { events }, auth,
  });
  const code = (offsetSteps = 0) => totpCode(SECRET, totpStep(t) + offsetSteps);
  const login = (body: Record<string, unknown>) => app.inject({ method: 'POST', url: '/api/auth/login', payload: body });
  const good = (username = 'boss') => ({ username, password: 'pw-pw-pw', code: code() });
  return { app, auth, authStore, clock, code, login, good };
}

describe('вход', () => {
  it('успех: cookie HttpOnly, SameSite=Strict, Secure, Max-Age 8 ч; /me; запись в аудит', async () => {
    const { app, login, good, authStore } = await setup();
    const r = await login(good());
    expect(r.statusCode).toBe(200);
    expect(r.json()).toMatchObject({ username: 'boss', roles: ['director', 'admin', 'auditor'] });
    const c = String(r.headers['set-cookie']);
    expect(c).toMatch(/^wv_session=[\w-]{40,}; HttpOnly; SameSite=Strict; Path=\/api; Max-Age=28800; Secure$/);
    const me = await app.inject({ url: '/api/auth/me', headers: { cookie: c.split(';')[0]! } });
    expect(me.json().username).toBe('boss');
    expect(authStore.auditLog.map((a) => a.action)).toEqual(['auth.login']);
  });

  it('неверный пароль, код, логин — одинаковый ответ 401 и запись в аудит', async () => {
    const { login, good, authStore } = await setup();
    const msgs = new Set<string>();
    for (const body of [{ ...good(), password: 'bad' }, { ...good(), code: '000000' }, { ...good('ghost') }]) {
      const r = await login(body);
      expect(r.statusCode).toBe(401);
      msgs.add(r.body);
    }
    expect(msgs.size).toBe(1);
    expect(authStore.auditLog.filter((a) => a.action === 'auth.login_failed')).toHaveLength(3);
  });

  it('код одноразовый: повтор того же кода отклоняется', async () => {
    const { login, good } = await setup();
    const b = good();
    expect((await login(b)).statusCode).toBe(200);
    expect((await login(b)).statusCode).toBe(401);
  });

  it('валидация тела', async () => {
    const { login } = await setup();
    expect((await login({})).statusCode).toBe(422);
    expect((await login({ username: 1, password: 'x', code: '1' })).statusCode).toBe(422);
  });

  it('блокировка после 10 попыток на логин: 429 + Retry-After; позже снова можно', async () => {
    const { login, good, clock } = await setup();
    for (let i = 0; i < 10; i++) expect((await login({ ...good(), password: 'bad' })).statusCode).toBe(401);
    const r = await login(good());
    expect(r.statusCode).toBe(429);
    expect(Number(r.headers['retry-after'])).toBeGreaterThan(0);
    clock.advance(16 * 60_000);
    expect((await login(good())).statusCode).toBe(200);
  });

  it('отключённый пользователь не входит и теряет сессию', async () => {
    const { app, login, good, authStore } = await setup();
    const c = String((await login(good())).headers['set-cookie']).split(';')[0]!;
    authStore.users.get('boss')!.active = false;
    expect((await app.inject({ url: '/api/auth/me', headers: { cookie: c } })).statusCode).toBe(401);
  });
});

describe('сессия', () => {
  it('истекает через 8 часов', async () => {
    const { app, login, good, clock } = await setup();
    const c = String((await login(good())).headers['set-cookie']).split(';')[0]!;
    clock.advance(SESSION_TTL_MS - 1000);
    expect((await app.inject({ url: '/api/auth/me', headers: { cookie: c } })).statusCode).toBe(200);
    clock.advance(2000);
    expect((await app.inject({ url: '/api/auth/me', headers: { cookie: c } })).statusCode).toBe(401);
  });
  it('выход отзывает сессию и пишет аудит', async () => {
    const { app, login, good, authStore } = await setup();
    const c = String((await login(good())).headers['set-cookie']).split(';')[0]!;
    const out = await app.inject({ method: 'POST', url: '/api/auth/logout', headers: { cookie: c } });
    expect(out.statusCode).toBe(200);
    expect(String(out.headers['set-cookie'])).toMatch(/Max-Age=0/);
    expect((await app.inject({ url: '/api/auth/me', headers: { cookie: c } })).statusCode).toBe(401);
    expect(authStore.auditLog.map((a) => a.action)).toEqual(['auth.login', 'auth.logout']);
  });
});

describe('права ролей (Q-14)', () => {
  it('режиссёр управляет шоу, но не карантином и не журналом; админ — наоборот; аудитор только читает', async () => {
    const { app, login, code } = await setup({ dir: ['director'], adm: ['admin'], aud: ['auditor'] });
    const cookies: Record<string, string> = {};
    for (const u of ['dir', 'adm', 'aud']) {
      const r = await login({ username: u, password: 'pw-pw-pw', code: code() });
      cookies[u] = String(r.headers['set-cookie']).split(';')[0]!;
    }
    const as = (u: string, method: 'GET' | 'POST', url: string, payload?: unknown) =>
      app.inject({ method, url, headers: { cookie: cookies[u]! }, ...(payload ? { payload: payload as any } : {}) }).then((r) => r.statusCode);

    expect(await as('dir', 'POST', '/api/control/scene', { scene: 'winner' })).toBe(200);
    expect(await as('adm', 'POST', '/api/control/scene', { scene: 'winner' })).toBe(403);
    expect(await as('aud', 'POST', '/api/control/scene', { scene: 'winner' })).toBe(403);
    expect(await as('dir', 'POST', '/api/control/window/open', { confirmed: true })).toBe(200);
    expect(await as('aud', 'POST', '/api/control/window/close', { confirmed: true })).toBe(403);

    const q = { ballotIds: ['11111111-1111-4111-8111-111111111111'], quarantined: true, reason: 'причина' };
    expect(await as('dir', 'POST', '/api/control/quarantine', q)).toBe(403);
    expect(await as('aud', 'POST', '/api/control/quarantine', q)).toBe(403);
    expect(await as('adm', 'POST', '/api/control/quarantine', q)).toBe(404); // роль прошла, бюллетеня нет

    for (const u of ['dir', 'adm', 'aud']) expect(await as(u, 'GET', '/api/control/state')).toBe(200);
    expect(await as('dir', 'GET', '/api/control/audit')).toBe(403);
    expect(await as('adm', 'GET', '/api/control/audit')).toBe(200);
    expect(await as('aud', 'GET', '/api/control/audit')).toBe(200);
    expect(await as('aud', 'GET', '/api/control/chain-check')).toBe(200);
    expect(await as('dir', 'GET', '/api/control/ballots')).toBe(403);
  });

  it('действия пишутся от имени вошедшего', async () => {
    const { app, login, good } = await setup();
    const c = String((await login(good())).headers['set-cookie']).split(';')[0]!;
    await app.inject({ method: 'POST', url: '/api/control/scene', headers: { cookie: c }, payload: { scene: 'intro' } });
    const a = (await app.inject({ url: '/api/control/audit', headers: { cookie: c } })).json();
    expect(a.items[0]).toMatchObject({ actor: 'boss', action: 'scene.set' });
  });
});
