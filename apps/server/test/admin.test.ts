import { describe, it, expect } from 'vitest';
import { buildApp } from '../src/app.js';
import { MemoryBallotStore } from '../src/ballots/memory-store.js';
import { MemoryEventStore } from '../src/event/memory-store.js';
import { MemoryAdminStore } from '../src/admin/memory-store.js';
import { StreamHub } from '../src/stream/hub.js';
import { AuthService } from '../src/auth/service.js';
import { MemoryAuthStore } from '../src/auth/memory-store.js';
import { hashPassword, totpCode, totpStep } from '../src/auth/crypto.js';
import type { Role } from '../src/auth/types.js';
import type { EventView } from '../src/event/types.js';

const SECRET = 'JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP';
const view = (windowStatus: EventView['windowStatus'] = 'not_open'): EventView => ({
  eventId: 'e', name: 'T', eventStatus: 'live', roundId: 'r', windowStatus, opensAt: null, closesAt: null, config: {}, contestants: [],
});
const UA = { code: 'UA', country: 'UA', name: 'Соня', order: 1 };
const AM = { code: 'AM', country: 'AM', name: 'Ани', order: 2 };

async function setup(windowStatus: EventView['windowStatus'] = 'not_open') {
  const authStore = new MemoryAuthStore();
  const users: Record<string, Role[]> = { adm: ['admin'], dir: ['director'], aud: ['auditor'] };
  for (const [u, roles] of Object.entries(users)) await authStore.createUser({ username: u, passwordHash: await hashPassword('pw-pw-pw'), totpSecret: SECRET, roles });
  const auth = new AuthService({ store: authStore, cookieSecure: false });
  const events = new MemoryEventStore(view(windowStatus));
  const admin = new MemoryAdminStore(events);
  const app = buildApp({
    store: new MemoryBallotStore() as any, verifyChallenge: async () => true, deviceHashSecret: 'secret-secret', limits: {} as any,
    checkDb: async () => true, stream: new StreamHub({ events }), control: { events }, auth, admin,
  });
  const cookies: Record<string, string> = {};
  for (const u of Object.keys(users)) {
    const r = await app.inject({ method: 'POST', url: '/api/auth/login', payload: { username: u, password: 'pw-pw-pw', code: totpCode(SECRET, totpStep(Date.now())) } });
    cookies[u] = String(r.headers['set-cookie']).split(';')[0]!;
  }
  const call = (as: string | null, method: 'GET' | 'POST' | 'PATCH', url: string, payload?: unknown) =>
    app.inject({ method, url, headers: as ? { cookie: cookies[as]! } : {}, ...(payload !== undefined ? { payload: payload as any } : {}) });
  return { app, events, admin, call };
}

describe('админка участников: доступ', () => {
  it('менять может только admin; режиссёр видит список; аудитор и аноним — нет', async () => {
    const { call } = await setup();
    expect((await call('adm', 'POST', '/api/admin/contestants', [UA])).statusCode).toBe(201);
    for (const who of ['dir', 'aud']) expect((await call(who, 'POST', '/api/admin/contestants', [AM])).statusCode).toBe(403);
    expect((await call(null, 'POST', '/api/admin/contestants', [AM])).statusCode).toBe(401);
    expect((await call('dir', 'GET', '/api/admin/contestants')).statusCode).toBe(200);
    expect((await call('adm', 'GET', '/api/admin/contestants')).statusCode).toBe(200);
    expect((await call('aud', 'GET', '/api/admin/contestants')).statusCode).toBe(403);
    const id = (await call('adm', 'GET', '/api/admin/contestants')).json().items[0].id;
    for (const who of ['dir', 'aud', null]) {
      expect((await call(who, 'PATCH', `/api/admin/contestants/${id}`, { name: 'X' })).statusCode).toBe(who ? 403 : 401);
      expect((await call(who, 'POST', `/api/admin/contestants/${id}/consents`, { purpose: 'photo', granted: true, textVersion: 'v1', method: 'form' })).statusCode).toBe(who ? 403 : 401);
      expect((await call(who, 'GET', `/api/admin/contestants/${id}/consents`)).statusCode).toBe(who ? 403 : 401);
    }
  });
});

describe('админка участников: создание', () => {
  it('создаёт пачку; новые участники без согласий (CN-01); аудит от имени admin', async () => {
    const { call, admin } = await setup();
    const r = await call('adm', 'POST', '/api/admin/contestants', [UA, AM]);
    expect(r.statusCode).toBe(201);
    expect(r.json().items).toHaveLength(2);
    expect(r.json().items[0]).toMatchObject({ code: 'UA', active: true, photoKey: null, consents: { name_country: false, photo: false, media: false, archive: false } });
    expect(admin.auditLog).toEqual([{ actor: 'adm', action: 'contestant.create' }]);
  });

  it('валидация: поля, формат кода, страна, имя, фото-путь, размер пачки', async () => {
    const { call } = await setup();
    const post = async (x: unknown) => (await call('adm', 'POST', '/api/admin/contestants', x)).statusCode;
    expect(await post([])).toBe(422);
    expect(await post({})).toBe(422);
    expect(await post(Array.from({ length: 201 }, (_, i) => ({ ...UA, code: `C${i}` })))).toBe(422);
    expect(await post([{ ...UA, code: 'bad code' }])).toBe(422);
    expect(await post([{ ...UA, country: 'ua' }])).toBe(422);
    expect(await post([{ ...UA, name: '   ' }])).toBe(422);
    expect(await post([{ ...UA, order: 1.5 }])).toBe(422);
    expect(await post([{ ...UA, photoKey: '../etc/passwd' }])).toBe(422);
    expect(await post([{ ...UA, photoKey: '/abs.jpg' }])).toBe(422);
    expect(await post([{ code: 'UA' }])).toBe(422);
    expect(await post([{ ...UA, photoKey: 'photos/ua.jpg', flag: '🇺🇦' }])).toBe(201);
  });

  it('страна — только код из ISO 3166-1; флаг подставляется из него', async () => {
    const { call } = await setup();
    const post = async (x: unknown) => (await call('adm', 'POST', '/api/admin/contestants', x)).statusCode;
    expect(await post([{ ...UA, country: 'ZZ' }])).toBe(422);  // две буквы, но страны такой нет
    expect(await post([{ ...UA, country: 'UKR' }])).toBe(422);
    const r = await call('adm', 'POST', '/api/admin/contestants', [UA, { ...AM, flag: '🏳️' }]);
    expect(r.statusCode).toBe(201);
    expect(r.json().items.map((x: any) => [x.country, x.flag])).toEqual([['UA', '🇺🇦'], ['AM', '🏳️']]); // свой флаг не затираем
  });

  it('дата рождения: необязательна, только прошлое и настоящая дата', async () => {
    const { call } = await setup();
    const post = async (x: unknown) => (await call('adm', 'POST', '/api/admin/contestants', x)).statusCode;
    expect(await post([{ ...UA, birthDate: '2012-02-31' }])).toBe(422);
    expect(await post([{ ...UA, birthDate: '25.04.2012' }])).toBe(422);
    expect(await post([{ ...UA, birthDate: '2030-01-01' }])).toBe(422);
    expect(await post([{ ...UA, birthDate: '1800-01-01' }])).toBe(422);
    const r = await call('adm', 'POST', '/api/admin/contestants', [{ ...UA, birthDate: '2012-04-25' }, AM]);
    expect(r.statusCode).toBe(201);
    expect(r.json().items.map((x: any) => x.birthDate)).toEqual(['2012-04-25', null]);
  });

  it('дубль кода — в запросе и с уже существующим; ничего не создаётся частично', async () => {
    const { call, admin } = await setup();
    expect((await call('adm', 'POST', '/api/admin/contestants', [UA, { ...AM, code: 'UA' }])).json().code).toBe('code_duplicate');
    expect(admin.rows).toHaveLength(0);
    await call('adm', 'POST', '/api/admin/contestants', [UA]);
    const r = await call('adm', 'POST', '/api/admin/contestants', [AM, UA]);
    expect(r.statusCode).toBe(422);
    expect(r.json()).toMatchObject({ code: 'code_taken', codes: ['UA'] });
    expect(admin.rows).toHaveLength(1);
  });

  it('после открытия окна добавлять нельзя', async () => {
    for (const w of ['open', 'closed'] as const) {
      const { call } = await setup(w);
      expect((await call('adm', 'POST', '/api/admin/contestants', [UA])).json().code).toBe('window_started');
    }
  });
});

describe('админка участников: изменение', () => {
  const create = async (w: EventView['windowStatus']) => {
    const s = await setup('not_open');
    const id = (await s.call('adm', 'POST', '/api/admin/contestants', [UA, AM])).json().items[0].id as string;
    s.events.view = view(w);
    return { ...s, id };
  };

  it('пока окно не открывалось — меняется всё, включая код и порядок; занятый код → 422', async () => {
    const { call, id } = await create('not_open');
    const r = await call('adm', 'PATCH', `/api/admin/contestants/${id}`, { code: 'UKR', order: 5, active: false, name: ' Соня К. ' });
    expect(r.statusCode).toBe(200);
    expect(r.json()).toMatchObject({ code: 'UKR', order: 5, active: false, name: 'Соня К.' });
    expect((await call('adm', 'PATCH', `/api/admin/contestants/${id}`, { code: 'AM' })).json().code).toBe('code_taken');
  });

  it('смена страны меняет и флаг', async () => {
    const { call, id } = await create('not_open');
    const r = await call('adm', 'PATCH', `/api/admin/contestants/${id}`, { country: 'DE' });
    expect(r.json()).toMatchObject({ country: 'DE', flag: '🇩🇪' });
    expect((await call('adm', 'PATCH', `/api/admin/contestants/${id}`, { country: 'ZZ' })).statusCode).toBe(422);
  });

  it('дату рождения можно менять и стирать даже при открытом окне', async () => {
    const { call, id } = await create('open');
    expect((await call('adm', 'PATCH', `/api/admin/contestants/${id}`, { birthDate: '2011-09-03' })).json().birthDate).toBe('2011-09-03');
    expect((await call('adm', 'PATCH', `/api/admin/contestants/${id}`, { birthDate: null })).json().birthDate).toBe(null);
    expect((await call('adm', 'PATCH', `/api/admin/contestants/${id}`, { birthDate: '2030-01-01' })).statusCode).toBe(422);
  });

  it('при открытом окне — только имя, фото, флаг; структурные поля заблокированы', async () => {
    const { call, id } = await create('open');
    expect((await call('adm', 'PATCH', `/api/admin/contestants/${id}`, { name: 'Новое имя', photoKey: 'p/x.jpg', flag: '🏳️' })).statusCode).toBe(200);
    for (const patch of [{ code: 'ZZ' }, { country: 'DE' }, { order: 9 }, { active: false }, { name: 'ok', order: 9 }]) {
      expect((await call('adm', 'PATCH', `/api/admin/contestants/${id}`, patch)).json().code).toBe('window_started');
    }
  });

  it('валидация и неизвестный участник', async () => {
    const { call, id } = await create('not_open');
    expect((await call('adm', 'PATCH', `/api/admin/contestants/${id}`, {})).statusCode).toBe(422);
    expect((await call('adm', 'PATCH', `/api/admin/contestants/${id}`, { country: 'XXX' })).statusCode).toBe(422);
    expect((await call('adm', 'PATCH', `/api/admin/contestants/${id}`, { unknown: 1 })).statusCode).toBe(422);
    expect((await call('adm', 'PATCH', `/api/admin/contestants/ffffffff-ffff-4fff-8fff-ffffffffffff`, { name: 'x' })).statusCode).toBe(404);
    expect((await call('adm', 'PATCH', `/api/admin/contestants/not-a-uuid`, { name: 'x' })).statusCode).toBe(404);
  });
});

describe('админка участников: согласия', () => {
  const ok = { purpose: 'photo', granted: true, textVersion: 'v1', method: 'подписанная форма' };

  it('согласие и отзыв работают в любой момент, в том числе при открытом окне; журнал сохраняется', async () => {
    const s = await setup('not_open');
    const id = (await s.call('adm', 'POST', '/api/admin/contestants', [UA])).json().items[0].id as string;
    s.events.view = view('open');
    expect((await s.call('adm', 'POST', `/api/admin/contestants/${id}/consents`, ok)).statusCode).toBe(201);
    expect((await s.call('adm', 'GET', '/api/admin/contestants')).json().items[0].consents.photo).toBe(true);
    expect((await s.call('adm', 'POST', `/api/admin/contestants/${id}/consents`, { ...ok, granted: false })).statusCode).toBe(201);
    expect((await s.call('adm', 'GET', '/api/admin/contestants')).json().items[0].consents.photo).toBe(false);
    const log = (await s.call('adm', 'GET', `/api/admin/contestants/${id}/consents`)).json().items;
    expect(log.map((x: any) => [x.granted, x.actor])).toEqual([[false, 'adm'], [true, 'adm']]);
    expect(s.admin.auditLog.map((a) => a.action)).toEqual(['contestant.create', 'consent.grant', 'consent.revoke']);
  });

  it('валидация: цель, способ подтверждения (CN-04), версия текста, срок', async () => {
    const s = await setup();
    const id = (await s.call('adm', 'POST', '/api/admin/contestants', [UA])).json().items[0].id as string;
    const post = async (b: unknown) => (await s.call('adm', 'POST', `/api/admin/contestants/${id}/consents`, b)).statusCode;
    expect(await post({ ...ok, purpose: 'selfie' })).toBe(422);
    expect(await post({ ...ok, granted: 'yes' })).toBe(422);
    expect(await post({ ...ok, method: '' })).toBe(422);
    expect(await post({ ...ok, textVersion: '' })).toBe(422);
    expect(await post({ ...ok, expiresAt: 'вчера' })).toBe(422);
    expect(await post({ ...ok, expiresAt: '2000-01-01T00:00:00Z' })).toBe(422); // уже истёк
    expect(await post({ ...ok, expiresAt: '2000-01-01T00:00:00Z', granted: false })).toBe(201); // отзыв с прошлой датой допустим
    expect(await post({ ...ok, expiresAt: new Date(Date.now() + 86_400_000).toISOString(), proofRef: 'docs/42.pdf' })).toBe(201);
    expect((await s.call('adm', 'POST', '/api/admin/contestants/ffffffff-ffff-4fff-8fff-ffffffffffff/consents', ok)).statusCode).toBe(404);
  });
});

describe('удаление персональных данных по запросу (CN-09, S-47)', () => {
  it('имя заменяется на код, дата рождения и фото стираются; код и бюллетени не трогаем', async () => {
    const s = await setup('not_open');
    const id = (await s.call('adm', 'POST', '/api/admin/contestants', [{ ...UA, birthDate: '2012-01-01', photoKey: 'p/ua.jpg' }])).json().items[0].id as string;
    const r = await s.call('adm', 'POST', `/api/admin/contestants/${id}/erase`);
    expect(r.statusCode).toBe(200);
    expect(r.json()).toEqual({ ok: true });
    const row = (await s.call('adm', 'GET', '/api/admin/contestants')).json().items[0];
    expect(row).toMatchObject({ code: 'UA', name: 'UA', birthDate: null, photoKey: null, active: true });
    expect(s.admin.auditLog.at(-1)).toMatchObject({ action: 'contestant.erase' });
  });

  it('доступно и при открытом окне, и у завершённого события (в отличие от обычной правки)', async () => {
    const s = await setup('not_open');
    const id = (await s.call('adm', 'POST', '/api/admin/contestants', [UA])).json().items[0].id as string;
    s.events.view = view('open');
    expect((await s.call('adm', 'POST', `/api/admin/contestants/${id}/erase`)).statusCode).toBe(200);
    // PATCH обычно не тронет структурные поля при открытом окне, но erase это не PATCH и не блокируется статусом события
    expect((await s.call('dir', 'POST', `/api/admin/contestants/${id}/erase`)).statusCode).toBe(403); // только admin
    expect((await s.call(null, 'POST', `/api/admin/contestants/${id}/erase`)).statusCode).toBe(401);
  });

  it('неизвестный участник → 404', async () => {
    const s = await setup();
    expect((await s.call('adm', 'POST', '/api/admin/contestants/ffffffff-ffff-4fff-8fff-ffffffffffff/erase')).statusCode).toBe(404);
  });
});
