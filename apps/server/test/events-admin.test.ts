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

const SECRET = 'JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP';
const people = (n: number) => Array.from({ length: n }, (_, i) => ({ code: `C${i}`, country: 'UA', name: `N${i}`, order: i + 1 }));

async function setup() {
  const authStore = new MemoryAuthStore();
  const users: Record<string, Role[]> = { adm: ['admin'], dir: ['director'], aud: ['auditor'] };
  for (const [u, roles] of Object.entries(users)) await authStore.createUser({ username: u, passwordHash: await hashPassword('pw-pw-pw'), totpSecret: SECRET, roles });
  const auth = new AuthService({ store: authStore, cookieSecure: false });
  const events = new MemoryEventStore(null);
  const admin = new MemoryAdminStore(events);
  const hub = new StreamHub({ events });
  const app = buildApp({
    store: new MemoryBallotStore() as any, verifyChallenge: async () => true, deviceHashSecret: 'secret-secret', limits: {} as any,
    checkDb: async () => true, stream: hub, control: { events }, auth, admin,
  });
  const cookies: Record<string, string> = {};
  for (const u of Object.keys(users)) {
    const r = await app.inject({ method: 'POST', url: '/api/auth/login', payload: { username: u, password: 'pw-pw-pw', code: totpCode(SECRET, totpStep(Date.now())) } });
    cookies[u] = String(r.headers['set-cookie']).split(';')[0]!;
  }
  const call = (as: string | null, method: 'GET' | 'POST' | 'PUT' | 'PATCH', url: string, payload?: unknown) =>
    app.inject({ method, url, headers: as ? { cookie: cookies[as]! } : {}, ...(payload !== undefined ? { payload: payload as any } : {}) });
  const adm = (method: 'GET' | 'POST' | 'PUT' | 'PATCH', url: string, payload?: unknown) => call('adm', method, url, payload);
  const create = async (name = 'Финал', config: unknown = {}) => (await adm('POST', '/api/admin/events', { name, config })).json();
  return { app, admin, hub, call, adm, create };
}

describe('события: доступ и создание', () => {
  it('только admin; режиссёр и аудитор — 403, аноним — 401', async () => {
    const { call } = await setup();
    for (const [who, code] of [['dir', 403], ['aud', 403], [null, 401]] as const) {
      expect((await call(who, 'GET', '/api/admin/events')).statusCode).toBe(code);
      expect((await call(who, 'POST', '/api/admin/events', { name: 'x' })).statusCode).toBe(code);
    }
  });

  it('создание: черновик, версия 1, полная конфигурация с умолчаниями, аудит', async () => {
    const { adm, admin } = await setup();
    const r = await adm('POST', '/api/admin/events', { name: '  Детское Евровидение  ', config: { scoring: { picksPerBallot: 3 } } });
    expect(r.statusCode).toBe(201);
    expect(r.json()).toMatchObject({ name: 'Детское Евровидение', status: 'draft', configVersion: 1, windowStatus: 'not_open' });
    expect(r.json().config).toMatchObject({ scoring: { picksPerBallot: 3, allowPartial: false }, voting: { graceSec: 5 }, locales: ['ru'] });
    expect(admin.auditLog.at(-1)!.action).toBe('event.create');
    const list = (await adm('GET', '/api/admin/events')).json();
    expect(list.items).toHaveLength(1);
    expect(list.workingEventId).toBe(r.json().id);
  });

  it('валидация названия и конфигурации; ошибки по полям', async () => {
    const { adm } = await setup();
    expect((await adm('POST', '/api/admin/events', { name: '  ' })).statusCode).toBe(422);
    expect((await adm('POST', '/api/admin/events', { name: 'x'.repeat(121) })).statusCode).toBe(422);
    const r = await adm('POST', '/api/admin/events', { name: 'x', config: { scoring: { scale: [1], picksPerBallot: 5 }, nonsense: 1 } });
    expect(r.statusCode).toBe(422);
    expect(r.json().code).toBe('config_invalid');
    expect(r.json().errors.map((e: any) => e.path)).toEqual(['nonsense']);
  });

  it('несуществующее и не-uuid событие — 404', async () => {
    const { adm } = await setup();
    expect((await adm('GET', '/api/admin/events/ffffffff-ffff-4fff-8fff-ffffffffffff')).statusCode).toBe(404);
    expect((await adm('GET', '/api/admin/events/nope')).statusCode).toBe(404);
  });
});

describe('события: конфигурация и версии', () => {
  it('сохранение: версия растёт, draft → configured, история и аудит', async () => {
    const { adm, admin } = await setup();
    const ev = await (async () => (await adm('POST', '/api/admin/events', { name: 'E' })).json())();
    const r = await adm('PUT', `/api/admin/events/${ev.id}/config?baseVersion=1`, { ...ev.config, voting: { graceSec: 9 }, locales: ['ru', 'en'] });
    expect(r.statusCode).toBe(200);
    expect(r.json()).toMatchObject({ version: 2, status: 'configured' });
    const v = (await adm('GET', `/api/admin/events/${ev.id}/config/versions`)).json().items;
    expect(v.map((x: any) => [x.version, x.actor])).toEqual([[2, 'adm'], [1, 'adm']]);
    expect(v[0].config.voting.graceSec).toBe(9);
    expect(v[1].config.voting.graceSec).toBe(5); // прошлая версия цела
    expect(admin.auditLog.map((a) => a.action)).toEqual(['event.create', 'config.save']);
  });

  it('защита от затирания: правка с устаревшей версии — 409', async () => {
    const { adm, create } = await setup();
    const ev = await create();
    await adm('PUT', `/api/admin/events/${ev.id}/config?baseVersion=1`, ev.config);
    const r = await adm('PUT', `/api/admin/events/${ev.id}/config?baseVersion=1`, ev.config);
    expect(r.statusCode).toBe(409);
    expect(r.json()).toMatchObject({ code: 'version_conflict', currentVersion: 2 });
    expect((await adm('PUT', `/api/admin/events/${ev.id}/config`, ev.config)).statusCode).toBe(422); // без baseVersion
  });

  it('невалидная конфигурация не сохраняется и версию не меняет', async () => {
    const { adm, create } = await setup();
    const ev = await create();
    const r = await adm('PUT', `/api/admin/events/${ev.id}/config?baseVersion=1`, { ...ev.config, scoring: { scale: [3, 2], picksPerBallot: 5, allowPartial: false } });
    expect(r.statusCode).toBe(422);
    expect(r.json().errors[0].path).toBe('scoring');
    expect((await adm('GET', `/api/admin/events/${ev.id}`)).json().configVersion).toBe(1);
  });

  it('при открытом окне scoring и features заблокированы, остальное правится (BRQ-03a)', async () => {
    const { adm, admin, create } = await setup();
    const ev = await create();
    admin.events[0]!.window = 'open';
    const scoring = await adm('PUT', `/api/admin/events/${ev.id}/config?baseVersion=1`, { ...ev.config, scoring: { ...ev.config.scoring, picksPerBallot: 3 } });
    expect(scoring.statusCode).toBe(409);
    expect(scoring.json()).toMatchObject({ code: 'window_open' });
    const ok = await adm('PUT', `/api/admin/events/${ev.id}/config?baseVersion=1`, { ...ev.config, voting: { graceSec: 10 } });
    expect(ok.statusCode).toBe(200);
  });

  it('у боевого события scoring заблокирован и после закрытия окна; у завершённого заморожено всё', async () => {
    const { adm, admin, create } = await setup();
    const ev = await create();
    admin.events[0]!.status = 'live'; admin.events[0]!.window = 'closed';
    const bad = await adm('PUT', `/api/admin/events/${ev.id}/config?baseVersion=1`, { ...ev.config, features: { equalize: false, showVotedCount: false } });
    expect(bad.json().code).toBe('window_open');
    admin.events[0]!.status = 'finished';
    const frozen = await adm('PUT', `/api/admin/events/${ev.id}/config?baseVersion=1`, ev.config);
    expect(frozen.json().code).toBe('event_frozen');
    expect((await adm('PATCH', `/api/admin/events/${ev.id}`, { name: 'Другое' })).json().code).toBe('event_frozen');
  });

  it('переименование', async () => {
    const { adm, create } = await setup();
    const ev = await create('Старое');
    expect((await adm('PATCH', `/api/admin/events/${ev.id}`, { name: 'Новое' })).json().name).toBe('Новое');
    expect((await adm('PATCH', `/api/admin/events/${ev.id}`, { name: '' })).statusCode).toBe(422);
  });
});

describe('события: статусы', () => {
  const to = (to: string, extra: Record<string, unknown> = {}) => ({ to, confirmed: true, ...extra });

  it('privacy-ссылка: без неё в бой нельзя, у боевого события её не убрать', async () => {
    const { adm, admin, create } = await setup();
    const ev = await create('Шоу', { scoring: { picksPerBallot: 3 } });
    const url = `/api/admin/events/${ev.id}/config`;
    await adm('PUT', `${url}?baseVersion=1`, ev.config);
    await adm('POST', '/api/admin/contestants', people(3));
    const st = (s: string) => adm('POST', `/api/admin/events/${ev.id}/status`, { to: s, confirmed: true, confirmedTwice: true });
    await st('rehearsal');
    const no = await st('live');
    expect([no.statusCode, no.json().code]).toEqual([409, 'privacy_url_missing']);

    const withUrl = { ...ev.config, texts: { ru: { privacyUrl: 'https://x.org/p' } } };
    await adm('PUT', `${url}?baseVersion=2`, withUrl);
    expect((await st('live')).statusCode).toBe(200);
    expect(admin.events[0]!.status).toBe('live');
    expect((await adm('PUT', `${url}?baseVersion=3`, ev.config)).json().code).toBe('privacy_url_missing');
  });

  it('полный путь: configured → rehearsal → live (новый раунд после репетиции) → finished → archived', async () => {
    const { adm, admin, hub, create } = await setup();
    const ev = await create('Шоу', { scoring: { picksPerBallot: 3 }, texts: { ru: { privacyUrl: 'https://x.org/p' } } });
    const st = (body: unknown) => adm('POST', `/api/admin/events/${ev.id}/status`, body);

    expect((await st(to('rehearsal'))).json().code).toBe('invalid_transition'); // сначала нужна сохранённая конфигурация
    await adm('PUT', `/api/admin/events/${ev.id}/config?baseVersion=1`, ev.config);
    expect((await st(to('rehearsal'))).json().code).toBe('not_enough_contestants');
    await adm('POST', '/api/admin/contestants', people(3));
    hub.setScene('winner'); // сцена прошлого события не должна переехать
    expect((await st({ to: 'rehearsal' })).json().code).toBe('confirm_required');
    const reh = await st(to('rehearsal'));
    expect(reh.statusCode).toBe(200);
    expect(reh.json().status).toBe('rehearsal');
    expect(hub.state.scene).toBe('board');

    admin.events[0]!.window = 'closed'; // репетиционное окно открывали и закрыли
    expect((await st(to('live'))).json().code).toBe('confirm_required'); // нужно двойное
    const live = await st(to('live', { confirmedTwice: true }));
    expect(live.json()).toMatchObject({ status: 'live', windowStatus: 'not_open' });
    expect(admin.newRounds).toBe(1);

    expect((await st(to('finished', { confirmedTwice: true }))).json().code).toBe('window_not_closed');
    admin.events[0]!.window = 'closed';
    expect((await st(to('finished', { confirmedTwice: true }))).json().status).toBe('finished');
    expect((await st(to('archived'))).json().status).toBe('archived');
    expect(admin.auditLog.filter((a) => a.action === 'event.status').map((a) => (a.payload as any).to)).toEqual(['rehearsal', 'live', 'finished', 'archived']);
  });

  it('второе событие не уходит в репетицию, пока идёт первое', async () => {
    const { adm, create } = await setup();
    const a = await create('A', { scoring: { picksPerBallot: 1, scale: [1] } });
    await adm('PUT', `/api/admin/events/${a.id}/config?baseVersion=1`, a.config);
    await adm('POST', '/api/admin/contestants', people(2));
    expect((await adm('POST', `/api/admin/events/${a.id}/status`, { to: 'rehearsal', confirmed: true })).statusCode).toBe(200);
    const b = await create('B', { scoring: { picksPerBallot: 1, scale: [1] } });
    await adm('PUT', `/api/admin/events/${b.id}/config?baseVersion=1`, b.config);
    expect((await adm('POST', `/api/admin/events/${b.id}/status`, { to: 'rehearsal', confirmed: true })).json().code).toBe('another_event_active');
  });

  it('неизвестный статус и откат с боевыми бюллетенями', async () => {
    const { adm, admin, create } = await setup();
    const ev = await create();
    expect((await adm('POST', `/api/admin/events/${ev.id}/status`, { to: 'paused', confirmed: true })).statusCode).toBe(422);
    admin.events[0]!.status = 'live'; admin.events[0]!.liveBallots = 7;
    expect((await adm('POST', `/api/admin/events/${ev.id}/status`, { to: 'rehearsal', confirmed: true })).json().code).toBe('has_live_ballots');
  });
});

describe('участники завершённого события', () => {
  it('добавлять и менять нельзя, согласие (отзыв) — можно', async () => {
    const { adm, admin, create } = await setup();
    const ev = await create();
    const id = (await adm('POST', `/api/admin/contestants?event=${ev.id}`, people(1))).json().items[0].id as string;
    admin.events[0]!.status = 'finished';
    expect((await adm('POST', `/api/admin/contestants?event=${ev.id}`, [{ code: 'NEW', country: 'UA', name: 'x', order: 9 }])).json().code).toBe('event_frozen');
    expect((await adm('PATCH', `/api/admin/contestants/${id}?event=${ev.id}`, { name: 'y' })).json().code).toBe('event_frozen');
    const c = await adm('POST', `/api/admin/contestants/${id}/consents?event=${ev.id}`, { purpose: 'photo', granted: false, textVersion: 'v1', method: 'письмо родителя' });
    expect(c.statusCode).toBe(201);
  });
});
