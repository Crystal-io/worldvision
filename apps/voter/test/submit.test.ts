import { describe, it, expect } from 'vitest';
import { sendWithRetry } from '../src/submit.js';
import { postBallot } from '../src/api.js';
import type { BallotOutcome } from '../src/types.js';

const ok: BallotOutcome = { kind: 'ok', status: 'accepted', votedCount: 7 };
const net: BallotOutcome = { kind: 'network' };
const rej = (httpStatus: number, code: string, retryAfterSec?: number): BallotOutcome => ({ kind: 'rejected', httpStatus, code, message: '', ...(retryAfterSec ? { retryAfterSec } : {}) });

function run(outcomes: BallotOutcome[], delays = [10, 20, 30]) {
  const slept: number[] = [];
  let i = 0;
  const attempt = async () => outcomes[Math.min(i++, outcomes.length - 1)]!;
  return { slept, promise: sendWithRetry(attempt, { delaysMs: delays, sleep: async (ms) => void slept.push(ms) }), calls: () => i };
}

describe('sendWithRetry (US-109)', () => {
  it('успех с первой попытки — без пауз', async () => {
    const r = run([ok]);
    expect(await r.promise).toEqual(ok);
    expect(r.slept).toEqual([]);
  });
  it('обрыв, затем успех', async () => {
    const r = run([net, net, ok]);
    expect(await r.promise).toEqual(ok);
    expect(r.slept).toEqual([10, 20]);
  });
  it('5xx повторяется, 429 уважает Retry-After (не более 10 с)', async () => {
    const r = run([rej(503, 'x'), rej(429, 'rate_limited', 3), rej(429, 'rate_limited', 99), ok], [10, 20, 30]);
    expect(await r.promise).toEqual(ok);
    expect(r.slept).toEqual([10, 3000, 10_000]);
  });
  it('окончательные отказы не повторяются', async () => {
    for (const o of [rej(403, 'window_closed'), rej(409, 'already_voted'), rej(422, 'invalid_ballot')]) {
      const r = run([o]);
      expect(await r.promise).toEqual(o);
      expect(r.calls()).toBe(1);
    }
  });
  it('после исчерпания попыток возвращает последний результат', async () => {
    const r = run([net], [1, 1]);
    expect(await r.promise).toEqual(net);
    expect(r.calls()).toBe(3);
  });
});

describe('postBallot', () => {
  const p = { deviceId: 'device-0001', token: 'tok', voteId: 'v', sentAt: 't', codes: ['AA', 'BB'] };
  const resp = (status: number, body: unknown, headers: Record<string, string> = {}) => async () => new Response(JSON.stringify(body), { status, headers });

  it('шлёт нужные заголовки и тело', async () => {
    let seen: { url: string; init: RequestInit } | undefined;
    const f = (async (url: string, init: RequestInit) => { seen = { url, init }; return new Response(JSON.stringify({ status: 'accepted', votedCount: 3 }), { status: 201 }); }) as unknown as typeof fetch;
    expect(await postBallot(p, f)).toEqual({ kind: 'ok', status: 'accepted', votedCount: 3 });
    expect(seen!.url).toBe('/api/ballots');
    expect((seen!.init.headers as Record<string, string>)['X-Device-Id']).toBe('device-0001');
    expect((seen!.init.headers as Record<string, string>)['X-Turnstile-Token']).toBe('tok');
    expect(JSON.parse(seen!.init.body as string).picks).toEqual([{ code: 'AA' }, { code: 'BB' }]);
  });
  it('duplicate (200) — успех', async () => {
    expect(await postBallot(p, resp(200, { status: 'duplicate', votedCount: null }) as unknown as typeof fetch)).toMatchObject({ kind: 'ok', status: 'duplicate' });
  });
  it('429 несёт Retry-After', async () => {
    const r = await postBallot(p, resp(429, { code: 'rate_limited', message: 'm' }, { 'Retry-After': '7' }) as unknown as typeof fetch);
    expect(r).toMatchObject({ kind: 'rejected', httpStatus: 429, code: 'rate_limited', retryAfterSec: 7 });
  });
  it('сбой сети → network', async () => {
    expect(await postBallot(p, (async () => { throw new TypeError('fail'); }) as unknown as typeof fetch)).toEqual({ kind: 'network' });
  });
});
