import { describe, it, expect } from 'vitest';
import { buildApp } from '../src/app.js';
import { MemoryBallotStore } from '../src/ballots/memory-store.js';
import { MemoryEventStore } from '../src/event/memory-store.js';
import { pickLocale } from '../src/event/service.js';
import { deviceHash } from '../src/device-hash.js';
import type { EventView } from '../src/event/types.js';

const view = (over: Partial<EventView> = {}): EventView => ({
  eventId: 'e1', name: 'WorldVision 2026', eventStatus: 'live', roundId: 'r1', windowStatus: 'open',
  opensAt: new Date('2026-12-23T19:00:00Z'), closesAt: null,
  config: { locales: ['ru', 'en'], texts: { ru: { rules: 'Правила' }, en: { rules: 'Rules' } } },
  contestants: [
    { code: 'BB', country: 'DE', name: 'Ян', photoKey: 'b.jpg', flag: 'de', order: 2, nameConsent: true, photoConsent: false },
    { code: 'AA', country: 'FR', name: 'Ася', photoKey: 'dir/a b.jpg', flag: null, order: 1, nameConsent: true, photoConsent: true },
    { code: 'CC', country: 'IT', name: 'Секрет', photoKey: 'c.jpg', flag: 'it', order: 3, nameConsent: false, photoConsent: false },
  ],
  ...over,
});

function setup(v: EventView | null = view(), photoBaseUrl: string | undefined = 'https://cdn.example/p/') {
  const events = new MemoryEventStore(v);
  const app = buildApp({
    store: new MemoryBallotStore(null, new Map()), verifyChallenge: async () => true, deviceHashSecret: 'test-secret',
    checkDb: async () => true, event: { events, photoBaseUrl, viewCacheMs: 0 },
  });
  return { app, events };
}

describe('GET /api/event', () => {
  it('отдаёт состояние, шкалу по числу выборов, участников по порядку', async () => {
    const r = await setup().app.inject({ url: '/api/event' });
    expect(r.statusCode).toBe(200);
    expect(r.headers['cache-control']).toBe('no-store');
    const j = r.json();
    expect(j.window).toEqual({ status: 'open', opensAt: '2026-12-23T19:00:00.000Z', closesAt: null, graceSec: 5 });
    expect(j.scoring).toEqual({ scale: [12, 10, 8, 7, 6], picksPerBallot: 5, allowPartial: false });
    expect(j.contestants.map((c: { code: string }) => c.code)).toEqual(['AA', 'BB', 'CC']);
    expect(j.voted).toBe(false);
    expect(j.preselect).toBeNull();
  });

  it('имя и фото только при согласии (D-20, CN-01)', async () => {
    const j = (await setup().app.inject({ url: '/api/event' })).json();
    const [aa, bb, cc] = j.contestants;
    expect(aa).toMatchObject({ name: 'Ася', photoUrl: 'https://cdn.example/p/dir/a%20b.jpg' });
    expect(bb).toMatchObject({ name: 'Ян', photoUrl: null });
    expect(cc).toMatchObject({ name: null, photoUrl: null, country: 'IT' });
    expect(JSON.stringify(j)).not.toContain('Секрет');
    expect(JSON.stringify(j)).not.toContain('c.jpg');
  });

  it('без PHOTO_BASE_URL фото не отдаются', async () => {
    const j = (await setup(view(), '').app.inject({ url: '/api/event' })).json();
    expect(j.contestants[0].photoUrl).toBeNull();
  });

  it('?c= предвыбирает известного участника, неизвестный игнорирует', async () => {
    const { app } = setup();
    expect((await app.inject({ url: '/api/event?c=BB' })).json().preselect).toBe('BB');
    expect((await app.inject({ url: '/api/event?c=ZZ' })).json().preselect).toBeNull();
  });

  it('voted по устройству; без заголовка false', async () => {
    const { app, events } = setup();
    events.voters.add(deviceHash('test-secret', 'device-0001'));
    expect((await app.inject({ url: '/api/event', headers: { 'x-device-id': 'device-0001' } })).json().voted).toBe(true);
    expect((await app.inject({ url: '/api/event', headers: { 'x-device-id': 'device-0002' } })).json().voted).toBe(false);
    expect((await app.inject({ url: '/api/event' })).json().voted).toBe(false);
  });

  it('тексты по Accept-Language', async () => {
    const { app } = setup();
    expect((await app.inject({ url: '/api/event', headers: { 'accept-language': 'en-US,en;q=0.9' } })).json().texts).toEqual({ rules: 'Rules' });
    expect((await app.inject({ url: '/api/event', headers: { 'accept-language': 'fr' } })).json().texts).toEqual({ rules: 'Правила' });
  });

  it('нет активного события → 404 no_active_event', async () => {
    const r = await setup(null).app.inject({ url: '/api/event' });
    expect(r.statusCode).toBe(404);
    expect(r.json().code).toBe('no_active_event');
  });

  it('кэш: параллельные и повторные запросы не грузят БД', async () => {
    const events = new MemoryEventStore(view());
    const app = buildApp({
      store: new MemoryBallotStore(null, new Map()), verifyChallenge: async () => true, deviceHashSecret: 's-secret-1',
      checkDb: async () => true, event: { events, viewCacheMs: 60_000 },
    });
    await Promise.all(Array.from({ length: 20 }, () => app.inject({ url: '/api/event' })));
    await app.inject({ url: '/api/event' });
    expect(events.calls).toBe(1);
  });
});

describe('pickLocale', () => {
  it('выбирает поддерживаемый язык, иначе первый', () => {
    expect(pickLocale('en-GB,ru;q=0.5', ['ru', 'en'])).toBe('en');
    expect(pickLocale('de', ['ru', 'en'])).toBe('ru');
    expect(pickLocale(undefined, ['ru'])).toBe('ru');
  });
});
