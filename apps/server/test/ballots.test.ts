import { describe, it, expect } from 'vitest';
import { DEFAULT_SCORING, verifyChain } from '@worldvision/engine';
import { buildApp } from '../src/app.js';
import { MemoryBallotStore } from '../src/ballots/memory-store.js';
import type { VotingContext } from '../src/ballots/types.js';

const codes = ['AA', 'BB', 'CC', 'DD', 'EE', 'FF'];
const contestants = new Map(codes.map((c, i) => [c, `00000000-0000-4000-8000-00000000000${i}`]));
const T0 = new Date('2026-12-23T20:00:00Z');

const ctx = (over: Partial<VotingContext> = {}): VotingContext => ({
  eventId: 'e1', eventStatus: 'live', roundId: 'r1', windowStatus: 'open', closedAt: null,
  scoring: DEFAULT_SCORING, graceSec: 5, showVotedCount: true, ...over,
});

function setup(c: VotingContext | null = ctx(), ok = true, now = T0) {
  const store = new MemoryBallotStore(c, contestants);
  const app = buildApp({ store, verifyChallenge: async () => ok, deviceHashSecret: 'test-secret', now: () => now, checkDb: async () => true });
  return { store, app };
}
let n = 0;
const vote = (app: ReturnType<typeof setup>['app'], over: { body?: object; device?: string; token?: string | null } = {}) => {
  const body = { voteId: `00000000-0000-4000-8000-${String(++n).padStart(12, '0')}`, sentAt: T0.toISOString(),
    picks: ['AA', 'BB', 'CC', 'DD', 'EE'].map((code) => ({ code })), ...over.body };
  return app.inject({
    method: 'POST', url: '/api/ballots', payload: body,
    headers: { 'x-device-id': over.device ?? 'device-0001', ...(over.token === null ? {} : { 'x-turnstile-token': over.token ?? 'tok' }) },
  });
};

describe('POST /api/ballots', () => {
  it('принимает бюллетень, начисляет 12-10-8-7-6, пишет цепочку', async () => {
    const { app, store } = setup();
    const r = await vote(app);
    expect(r.statusCode).toBe(201);
    expect(r.json()).toMatchObject({ status: 'accepted', votedCount: 1 });
    expect(store.chain[0]!.ballot.picks.map((p) => p.points)).toEqual([12, 10, 8, 7, 6]);
    expect(store.chain[0]!.ballot.deviceHash).not.toContain('device-0001'); // только HMAC
  });

  it('идемпотентность: тот же voteId → 200 duplicate, записи не прибавляется', async () => {
    const { app, store } = setup();
    const body = { voteId: '11111111-1111-4111-8111-111111111111' };
    expect((await vote(app, { body })).statusCode).toBe(201);
    const r = await vote(app, { body });
    expect(r.statusCode).toBe(200);
    expect(r.json().status).toBe('duplicate');
    expect(store.chain).toHaveLength(1);
  });

  it('другой voteId с того же устройства → 409 already_voted', async () => {
    const { app } = setup();
    await vote(app);
    const r = await vote(app);
    expect(r.statusCode).toBe(409);
    expect(r.json().code).toBe('already_voted');
  });

  it('разные устройства голосуют, цепочка цела', async () => {
    const { app, store } = setup();
    for (let i = 0; i < 5; i++) expect((await vote(app, { device: `device-000${i}` })).statusCode).toBe(201);
    expect(verifyChain(store.chain)).toBe(-1);
  });

  it('в репетиции голоса тестовые: устройство может голосовать повторно', async () => {
    const { app } = setup(ctx({ eventStatus: 'rehearsal' }));
    expect((await vote(app)).statusCode).toBe(201);
    expect((await vote(app)).statusCode).toBe(201);
  });

  it('нет токена или проверка не пройдена → 403 challenge_failed', async () => {
    expect((await vote(setup().app, { token: null })).json().code).toBe('challenge_failed');
    const r = await vote(setup(ctx(), false).app);
    expect(r.statusCode).toBe(403);
    expect(r.json().code).toBe('challenge_failed');
  });

  it('окно не открыто / нет события → 403 window_not_open', async () => {
    expect((await vote(setup(ctx({ windowStatus: 'not_open' })).app)).json().code).toBe('window_not_open');
    expect((await vote(setup(null).app)).json().code).toBe('window_not_open');
  });

  describe('закрытое окно и grace (D-25)', () => {
    const closedAt = new Date(T0.getTime() - 3000);
    const closed = ctx({ windowStatus: 'closed', closedAt });
    it('в пределах grace и отправлен до закрытия → принят', async () => {
      const sentAt = new Date(closedAt.getTime() - 1000).toISOString();
      expect((await vote(setup(closed).app, { body: { sentAt } })).statusCode).toBe(201);
    });
    it('отправлен после закрытия → window_closed', async () => {
      const sentAt = new Date(closedAt.getTime() + 4000).toISOString();
      expect((await vote(setup(closed).app, { body: { sentAt } })).json().code).toBe('window_closed');
    });
    it('grace истёк → window_closed', async () => {
      const late = new Date(closedAt.getTime() + 6000);
      const sentAt = new Date(closedAt.getTime() - 1000).toISOString();
      expect((await vote(setup(closed, true, late).app, { body: { sentAt } })).json().code).toBe('window_closed');
    });
  });

  describe('правила бюллетеня → 422', () => {
    const cases: [string, { code: string }[], string][] = [
      ['мало выборов', ['AA', 'BB'].map((code) => ({ code })), 'too_few'],
      ['дубль', ['AA', 'AA', 'CC', 'DD', 'EE'].map((code) => ({ code })), 'duplicate'],
      ['неизвестный участник', ['AA', 'BB', 'CC', 'DD', 'ZZ'].map((code) => ({ code })), 'unknown_contestant'],
      ['слишком много', ['AA', 'BB', 'CC', 'DD', 'EE', 'FF'].map((code) => ({ code })), 'too_many'],
    ];
    for (const [name, picks, reason] of cases) {
      it(name, async () => {
        const r = await vote(setup().app, { body: { picks } });
        expect(r.statusCode).toBe(422);
        expect(r.json()).toMatchObject({ code: 'invalid_ballot', details: { reason } });
      });
    }
    it('allowPartial=true принимает неполный бюллетень', async () => {
      const app = setup(ctx({ scoring: { ...DEFAULT_SCORING, allowPartial: true } })).app;
      const r = await vote(app, { body: { picks: [{ code: 'AA' }, { code: 'BB' }] } });
      expect(r.statusCode).toBe(201);
    });
  });

  it('кривой запрос → 422 validation', async () => {
    const { app } = setup();
    expect((await vote(app, { body: { voteId: 'not-a-uuid' } })).json().code).toBe('validation');
    expect((await vote(app, { body: { sentAt: 'вчера' } })).json().code).toBe('validation');
    expect((await vote(app, { device: 'x' })).json().code).toBe('validation');
  });

  it('votedCount = null, если счётчик выключен', async () => {
    const r = await vote(setup(ctx({ showVotedCount: false })).app);
    expect(r.json().votedCount).toBeNull();
  });
});
