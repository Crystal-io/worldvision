import { describe, it, expect } from 'vitest';
import { buildApp } from '../src/app.js';
import { MemoryBallotStore } from '../src/ballots/memory-store.js';
import { MemoryEventStore } from '../src/event/memory-store.js';
import { StreamHub } from '../src/stream/hub.js';
import type { EventView } from '../src/event/types.js';

import { AuthService } from '../src/auth/service.js';
import { MemoryAuthStore } from '../src/auth/memory-store.js';
import { hashPassword, totpCode, totpStep } from '../src/auth/crypto.js';
import type { Role } from '../src/auth/types.js';

const SECRET = 'JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP';
let H: Record<string, string> = {};
const view = (over: Partial<EventView> = {}, config: Record<string, unknown> = {}): EventView => ({
  eventId: 'e', name: 'T', eventStatus: 'live', roundId: 'r', windowStatus: 'not_open', opensAt: null, closesAt: null,
  config: { locales: ['ru'], ...config },
  contestants: ['AA', 'BB'].map((code, i) => ({ code, country: 'XX', name: code, photoKey: null, flag: null, order: i + 1, nameConsent: true, photoConsent: false })),
  ...over,
});

async function setup(v: EventView | null = view(), config?: Record<string, unknown>, roles: Role[] = ['director', 'admin', 'auditor']) {
  const events = new MemoryEventStore(v && config ? { ...v, config: { ...v.config, ...config } } : v);
  const hub = new StreamHub({ events, viewRefreshMs: 1, refreshMs: 1 });
  const authStore = new MemoryAuthStore();
  await authStore.createUser({ username: 'boss', passwordHash: await hashPassword('pw-pw-pw'), totpSecret: SECRET, roles });
  const auth = new AuthService({ store: authStore, cookieSecure: false });
  const app = buildApp({
    store: new MemoryBallotStore() as any, verifyChallenge: async () => true, deviceHashSecret: 'secret-secret',
    limits: { ip: { allow: () => true }, device: { allow: () => true } } as any,
    checkDb: async () => true, stream: hub, control: { events }, auth,
  });
  const lr = await app.inject({ method: 'POST', url: '/api/auth/login', payload: { username: 'boss', password: 'pw-pw-pw', code: totpCode(SECRET, totpStep(Date.now())) } });
  const cookie = String(lr.headers['set-cookie']).split(';')[0]!;
  H = { cookie };
  const post = (url: string, payload: unknown, headers: Record<string, string> = { cookie }) =>
    app.inject({ method: 'POST', url, headers, payload: payload as any });
  return { events, hub, app, post, authStore, cookie };
}

describe('пульт: доступ', () => {
  it('без сессии и с чужим cookie — 401', async () => {
    const { app, cookie } = await setup();
    expect((await app.inject({ method: 'GET', url: '/api/control/state' })).statusCode).toBe(401);
    expect((await app.inject({ method: 'GET', url: '/api/control/state', headers: { cookie: 'wv_session=wrong' } })).statusCode).toBe(401);
    expect((await app.inject({ method: 'GET', url: '/api/control/state', headers: { cookie } })).statusCode).toBe(200);
  });
  it('без control в deps маршрутов нет', async () => {
    const events = new MemoryEventStore(view());
    const app = buildApp({ store: new MemoryBallotStore() as any, verifyChallenge: async () => true, deviceHashSecret: 'secret-secret',
      limits: {} as any, checkDb: async () => true, stream: new StreamHub({ events }) });
    expect((await app.inject({ method: 'GET', url: '/api/control/state', headers: H })).statusCode).toBe(404);
  });
});

describe('пульт: окно', () => {
  it('open → close, повторное открытие закрытого запрещено (D-28), всё пишется в аудит', async () => {
    const { post, events } = await setup();
    expect((await post('/api/control/window/open', {})).statusCode).toBe(422); // без confirmed
    const o = await post('/api/control/window/open', { confirmed: true });
    expect(o.statusCode).toBe(200);
    expect(o.json().status).toBe('open');
    expect((await post('/api/control/window/open', { confirmed: true })).statusCode).toBe(409);
    const c = await post('/api/control/window/close', { confirmed: true });
    expect(c.json().status).toBe('closed');
    expect(c.json().closesAt).toBeTruthy();
    expect((await post('/api/control/window/open', { confirmed: true })).statusCode).toBe(409);
    expect((await post('/api/control/window/close', { confirmed: true })).statusCode).toBe(409);
    expect((await post('/api/control/window/pause', { confirmed: true })).statusCode).toBe(404);
    expect(events.view!.windowStatus).toBe('closed');
  });
  it('нет активного события → 404', async () => {
    expect((await (await setup(null)).post('/api/control/window/open', { confirmed: true })).statusCode).toBe(404);
  });
});

describe('пульт: сцена и оверлей', () => {
  it('сцена меняется, неизвестная и finale — отказ', async () => {
    const { post, hub, events } = await setup();
    expect((await post('/api/control/scene', { scene: 'winner' })).statusCode).toBe(200);
    expect(hub.state.scene).toBe('winner');
    expect((await post('/api/control/scene', { scene: 'disco' })).statusCode).toBe(422);
    expect((await post('/api/control/scene', { scene: 'finale' })).statusCode).toBe(409);
    expect(events.auditLog.some((a) => a.action === 'scene.set')).toBe(true);
  });
  it('оверлей включается и снимается; снятие чужого ничего не трогает', async () => {
    const { post, hub } = await setup();
    await post('/api/control/overlay', { overlay: 'freeze', on: true });
    expect(hub.state.overlay).toBe('freeze');
    await post('/api/control/overlay', { overlay: 'blackout', on: false });
    expect(hub.state.overlay).toBe('freeze');
    await post('/api/control/overlay', { overlay: 'freeze', on: false });
    expect(hub.state.overlay).toBeNull();
    expect((await post('/api/control/overlay', { overlay: 'x', on: true })).statusCode).toBe(422);
    expect((await post('/api/control/overlay', { overlay: 'freeze' })).statusCode).toBe(422);
  });
});

describe('пульт: финал', () => {
  const eq = { features: { equalize: true }, equalize: { finaleDurationSec: 12 } };
  it('нужны оба подтверждения', async () => {
    const { post } = await setup(view({ windowStatus: 'closed' }), eq);
    expect((await post('/api/control/finale/start', { confirmed: true })).statusCode).toBe(422);
  });
  it('режим Real → 409', async () => {
    const { post } = await setup(view({ windowStatus: 'closed' }));
    expect((await post('/api/control/finale/start', { confirmed: true, confirmedTwice: true })).json().code).toBe('mode_real');
  });
  it('окно открыто → 409', async () => {
    const { post } = await setup(view({ windowStatus: 'open' }), eq);
    expect((await post('/api/control/finale/start', { confirmed: true, confirmedTwice: true })).json().code).toBe('window_not_closed');
  });
  it('запуск: длительность из конфига, повторный запуск → 409, сцена finale', async () => {
    const { post, hub } = await setup(view({ windowStatus: 'closed' }), eq);
    const r = await post('/api/control/finale/start', { confirmed: true, confirmedTwice: true, targetOverride: 99 });
    expect(r.statusCode).toBe(200);
    expect(r.json().durationSec).toBe(12);
    expect(hub.state.scene).toBe('finale');
    expect(hub.state.finale?.target).toBe(99);
    expect((await post('/api/control/finale/start', { confirmed: true, confirmedTwice: true })).json().code).toBe('finale_running');
  });
  it('targetOverride должен быть целым ≥ 0', async () => {
    const { post } = await setup(view({ windowStatus: 'closed' }), eq);
    expect((await post('/api/control/finale/start', { confirmed: true, confirmedTwice: true, targetOverride: -1 })).statusCode).toBe(422);
  });
  it('сброс финала только в репетиции', async () => {
    const live = await setup(view({ windowStatus: 'closed' }), eq);
    await live.post('/api/control/finale/start', { confirmed: true, confirmedTwice: true });
    expect((await live.post('/api/control/finale/reset', { confirmed: true })).json().code).toBe('not_rehearsal');
    const reh = await setup(view({ windowStatus: 'closed', eventStatus: 'rehearsal' }), eq);
    await reh.post('/api/control/finale/start', { confirmed: true, confirmedTwice: true });
    expect((await reh.post('/api/control/finale/reset', { confirmed: true })).statusCode).toBe(200);
    expect(reh.hub.state.finale).toBeNull();
    expect(reh.hub.state.scene).toBe('board');
  });
});

describe('пульт: состояние', () => {
  it('raw и display рядом, метрики', async () => {
    const { app, events } = await setup(view({ windowStatus: 'open' }));
    events.counts = new Map([['AA', new Map([[12, 2]])], ['BB', new Map([[10, 1]])]]);
    events.stats = { ballots: 3, quarantined: 1 };
    const s = (await app.inject({ method: 'GET', url: '/api/control/state', headers: H })).json();
    expect(s).toMatchObject({ eventStatus: 'live', scene: 'board', mode: 'real', phase: 'live', ballots: 3, quarantined: 1, boardsConnected: 0, window: { status: 'open' } });
    expect(s.raw).toEqual([{ code: 'AA', points: 24 }, { code: 'BB', points: 10 }]);
    expect(s.display.map((d: any) => [d.code, d.points, d.rank])).toEqual([['AA', 24, 1], ['BB', 10, 2]]);
  });
});

describe('пульт: карантин, аудит, цепочка', () => {
  const U1 = '11111111-1111-4111-8111-111111111111';
  const U2 = '22222222-2222-4222-8222-222222222222';
  const b = (id: string, seq: number) => ({ id, seq, createdAt: new Date(), device: 'abcd1234', picks: [{ code: 'AA', points: 12 }], quarantined: false, reason: null });
  const withBallots = async (config?: Record<string, unknown>) => {
    const s = await setup(view({ windowStatus: 'open' }), config);
    s.events.ballots = [b(U1, 2), b(U2, 1)];
    return s;
  };

  it('список бюллетеней и фильтр карантина', async () => {
    const { app, post } = await withBallots();
    await post('/api/control/quarantine', { ballotIds: [U1], quarantined: true, reason: 'повтор устройства' });
    const all = (await app.inject({ method: 'GET', url: '/api/control/ballots', headers: H })).json();
    expect(all.items).toHaveLength(2);
    const q = (await app.inject({ method: 'GET', url: '/api/control/ballots?quarantined=1', headers: H })).json();
    expect(q.items.map((x: any) => x.id)).toEqual([U1]);
  });

  it('карантин: ставит, идемпотентен, пишет аудит и будит табло', async () => {
    const { post, events } = await withBallots();
    const r = await post('/api/control/quarantine', { ballotIds: [U1, U2, U1], quarantined: true, reason: ' подозрительно ' });
    expect(r.statusCode).toBe(200);
    expect(r.json()).toEqual({ changed: 2, requested: 2 });
    expect((await post('/api/control/quarantine', { ballotIds: [U1], quarantined: true, reason: 'ещё раз' })).json().changed).toBe(0);
    expect(events.auditLog.find((a) => a.action === 'quarantine.on')?.payload).toMatchObject({ reason: 'подозрительно' });
    expect((await post('/api/control/quarantine', { ballotIds: [U1], quarantined: false, reason: 'ложная тревога' })).json().changed).toBe(1);
  });

  it('валидация', async () => {
    const { post } = await withBallots();
    const ok = { ballotIds: [U1], quarantined: true, reason: 'причина' };
    expect((await post('/api/control/quarantine', { ...ok, ballotIds: [] })).statusCode).toBe(422);
    expect((await post('/api/control/quarantine', { ...ok, ballotIds: ['x'] })).statusCode).toBe(422);
    expect((await post('/api/control/quarantine', { ...ok, quarantined: 'yes' })).statusCode).toBe(422);
    expect((await post('/api/control/quarantine', { ...ok, reason: 'a' })).statusCode).toBe(422);
    expect((await post('/api/control/quarantine', { ...ok, reason: '   ' })).statusCode).toBe(422);
    expect((await post('/api/control/quarantine', { ...ok, ballotIds: ['33333333-3333-4333-8333-333333333333'] })).statusCode).toBe(404);
    expect((await post('/api/control/quarantine', ok, {})).statusCode).toBe(401);
  });

  it('второй подтверждающий — если включён в конфиге', async () => {
    const { post } = await withBallots({ quarantine: { requireApprover: true } });
    const ok = { ballotIds: [U1], quarantined: true, reason: 'причина' };
    expect((await post('/api/control/quarantine', ok)).json().code).toBe('approver_required');
    expect((await post('/api/control/quarantine', { ...ok, approvedBy: 'Анна' })).statusCode).toBe(200);
  });

  it('аудит: последние действия первыми; chain-check', async () => {
    const { app, post, events } = await withBallots();
    await post('/api/control/scene', { scene: 'winner' });
    await post('/api/control/overlay', { overlay: 'freeze', on: true });
    const a = (await app.inject({ method: 'GET', url: '/api/control/audit', headers: H })).json();
    expect(a.items.map((x: any) => x.action)).toEqual(['overlay.set', 'scene.set']);
    events.chain = { ok: false, count: 9, brokenAtSeq: 4, lastHash: 'ab'.repeat(32) };
    const c = (await app.inject({ method: 'GET', url: '/api/control/chain-check', headers: H })).json();
    expect(c).toEqual({ ok: false, count: 9, brokenAtSeq: 4, lastHash: 'ab'.repeat(32) });
    expect(events.auditLog.at(-1)!.action).toBe('chain.check');
  });
});

describe('пульт: экран QR', () => {
  it('сцена qr разрешена; состояние отдаёт ссылку и таймер', async () => {
    const { post, app, cookie } = await setup(view({ windowStatus: 'open' }));
    expect((await post('/api/control/scene', { scene: 'qr' })).statusCode).toBe(200);
    expect((await post('/api/control/window/timer', { seconds: 120 })).statusCode).toBe(200);
    const s = (await app.inject({ method: 'GET', url: '/api/control/state', headers: { cookie } })).json();
    expect(s.scene).toBe('qr');
    expect(s.voteUrl).toBe('http://localhost:5173/');
    expect(Date.parse(s.qr.closeAt) - Date.now()).toBeGreaterThan(110_000);
  });

  it('таймер: границы, только при открытом окне, снятие, сброс при закрытии окна, аудит', async () => {
    const { post, events, hub } = await setup(view({ windowStatus: 'open' }));
    for (const bad of [5, 7201, 1.5, 'x', undefined]) expect((await post('/api/control/window/timer', { seconds: bad })).statusCode).toBe(422);
    expect((await post('/api/control/window/timer', { seconds: 30 })).statusCode).toBe(200);
    expect(hub.state.closeAtMs).not.toBeNull();
    expect((await post('/api/control/window/timer', { seconds: null })).json().closeAt).toBeNull();
    await post('/api/control/window/timer', { seconds: 30 });
    await post('/api/control/window/close', { confirmed: true });
    expect(hub.state.closeAtMs).toBeNull();
    expect((await post('/api/control/window/timer', { seconds: 30 })).json().code).toBe('window_not_open');
    expect(events.auditLog.filter((a) => a.action === 'window.timer')).toHaveLength(3);
  });

  it('предвыбор участника: известный код, null, неизвестный — 422', async () => {
    const { post, hub, events } = await setup(view({ windowStatus: 'open' }));
    events.view = { ...events.view!, contestants: [{ code: 'UA', country: 'UA', name: 'Соня', photoKey: null, flag: null, order: 1, nameConsent: true, photoConsent: false }] };
    const r = await post('/api/control/qr', { code: 'UA' });
    expect(r.json()).toEqual({ code: 'UA', url: 'http://localhost:5173/?c=UA' });
    expect(hub.state.qrCode).toBe('UA');
    expect((await post('/api/control/qr', { code: 'ZZ' })).statusCode).toBe(422);
    expect((await post('/api/control/qr', { code: 5 })).statusCode).toBe(422);
    expect((await post('/api/control/qr', { code: null })).json().url).toBe('http://localhost:5173/');
    expect(hub.state.qrCode).toBeNull();
  });
});
