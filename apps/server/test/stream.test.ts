import { describe, it, expect } from 'vitest';
import { buildApp } from '../src/app.js';
import { MemoryBallotStore } from '../src/ballots/memory-store.js';
import { MemoryEventStore } from '../src/event/memory-store.js';
import { StreamHub } from '../src/stream/hub.js';
import { buildFrameBody } from '../src/stream/frame.js';
import type { EventView } from '../src/event/types.js';
import type { BoardMessage } from '../src/stream/frame.js';

const codes = ['AA', 'BB', 'CC', 'DD'];
const view = (config: Record<string, unknown> = {}): EventView => ({
  eventId: 'e', name: 'T', eventStatus: 'live', roundId: 'r', windowStatus: 'open', opensAt: null, closesAt: null,
  config: { locales: ['ru'], ...config },
  contestants: codes.map((code, i) => ({
    code, country: 'XX', name: `N-${code}`, photoKey: `${code}.jpg`, flag: null, order: i + 1,
    nameConsent: code !== 'CC', photoConsent: code === 'AA',
  })),
});
const counts = (o: Record<string, Record<number, number>>) =>
  new Map(Object.entries(o).map(([c, m]) => [c, new Map(Object.entries(m).map(([p, n]) => [Number(p), n]))]));

function setup(config: Record<string, unknown> = {}, opts: { max?: number } = {}) {
  const events = new MemoryEventStore(view(config));
  let t = 1_000_000;
  const clock = { advance: (ms: number) => { t += ms; } };
  const hub = new StreamHub({ events, photoBaseUrl: 'https://cdn.x', tickMs: 50, viewRefreshMs: 1, refreshMs: 1, maxSubscribers: opts.max, now: () => t });
  return { events, hub, clock };
}
const collect = async (hub: StreamHub) => {
  const msgs: BoardMessage[] = [];
  const unsub = await hub.subscribe((m) => msgs.push(m));
  return { msgs, unsub: unsub! };
};

describe('кадр (buildFrameBody)', () => {
  const state = { scene: 'board' as const, overlay: null, finale: null };
  it('Real: score = raw, места по сумме и тай-брейку, строки по порядку мест', () => {
    const f = buildFrameBody(view(), counts({ AA: { 12: 1 }, BB: { 10: 1, 8: 1 }, CC: { 12: 1 } }), state, 0, 'https://cdn.x');
    expect(f.mode).toBe('real');
    expect(f.rows.map((r) => [r.code, r.score, r.rank])).toEqual([['BB', 18, 1], ['AA', 12, 2], ['CC', 12, 2], ['DD', 0, 4]]);
  });
  it('topN: из настроек, по умолчанию 10', () => {
    expect(buildFrameBody(view(), counts({}), state, 0).topN).toBe(10);
    expect(buildFrameBody(view({ scoreboard: { topN: 3 } }), counts({}), state, 0).topN).toBe(3);
  });
  it('согласия: имя и фото только при согласии', () => {
    const f = buildFrameBody(view(), counts({}), state, 0, 'https://cdn.x');
    const by = Object.fromEntries(f.rows.map((r) => [r.code, r]));
    expect(by.AA).toMatchObject({ name: 'N-AA', photoUrl: 'https://cdn.x/AA.jpg' });
    expect(by.BB).toMatchObject({ name: 'N-BB', photoUrl: null });
    expect(by.CC).toMatchObject({ name: null, photoUrl: null });
  });
  it('финал: t=0 равен raw, середина между, t=1 все равны максимуму и ранг 1', () => {
    const v = view({ features: { equalize: true }, equalize: { strategy: 'converge_to_max', banner: { ru: 'Вместе!' } } });
    const c = counts({ AA: { 10: 1 }, BB: { 4: 1 } });
    const fin = { startedAtMs: 0, durationMs: 1000, rawAtStart: { AA: 10, BB: 4, CC: 0, DD: 0 } };
    const at = (t: number) => buildFrameBody(v, c, { ...state, finale: fin }, t);
    expect(at(0).rows.map((r) => r.score)).toEqual([10, 4, 0, 0]);
    expect(at(500).rows.find((r) => r.code === 'BB')!.score).toBeGreaterThan(4);
    const end = at(1000);
    expect(end.rows.every((r) => r.score === 10 && r.rank === 1)).toBe(true);
    expect(end.phase).toBe('finale');
    expect(end.finaleT).toBe(1);
    expect(end.banner).toBe('Вместе!');
  });
  it('голоса после старта финала на кадр не влияют', () => {
    const v = view({ features: { equalize: true } });
    const fin = { startedAtMs: 0, durationMs: 1000, rawAtStart: { AA: 10, BB: 4, CC: 0, DD: 0 } };
    const late = counts({ AA: { 12: 50 } });
    expect(buildFrameBody(v, late, { ...state, finale: fin }, 1000).rows.every((r) => r.score === 10)).toBe(true);
  });
  it('equalize выключен: финал игнорируется, режим real', () => {
    const f = buildFrameBody(view(), counts({ AA: { 5: 1 } }), { ...state, finale: { startedAtMs: 0, durationMs: 1, rawAtStart: {} } }, 99);
    expect(f.mode).toBe('real');
    expect(f.phase).toBe('live');
    expect(f.rows.find((r) => r.code === 'AA')!.score).toBe(5);
  });
});

describe('StreamHub', () => {
  it('первым — snapshot; потом frame только при изменении, seq растёт', async () => {
    const { hub, events } = setup();
    const { msgs, unsub } = await collect(hub);
    expect(msgs[0]).toMatchObject({ type: 'snapshot', seq: 1 });
    await hub.tick();
    expect(msgs).toHaveLength(1); // не изменилось — молчим
    events.counts = counts({ AA: { 12: 1 } });
    hub.markDirty();
    await hub.tick();
    expect(msgs[1]).toMatchObject({ type: 'frame', seq: 2 });
    expect(msgs[1]!.rows[0]).toMatchObject({ code: 'AA', score: 12, rank: 1 });
    unsub();
  });

  it('новый подписчик получает актуальный snapshot без лишнего seq', async () => {
    const { hub } = setup();
    const a = await collect(hub);
    const b = await collect(hub);
    expect(b.msgs[0]).toMatchObject({ type: 'snapshot', seq: a.msgs[0]!.seq });
    a.unsub(); b.unsub();
  });

  it('сцена и оверлей уходят в следующем кадре', async () => {
    const { hub } = setup();
    const { msgs, unsub } = await collect(hub);
    hub.setScene('fight');
    hub.setOverlay('blackout');
    await hub.tick();
    expect(msgs.at(-1)).toMatchObject({ scene: 'fight', overlay: 'blackout' });
    unsub();
  });

  it('freeze: числа замирают, пока голоса копятся; после снятия догоняют', async () => {
    const { hub, events } = setup();
    const { msgs, unsub } = await collect(hub);
    events.counts = counts({ AA: { 12: 1 } });
    hub.markDirty();
    await hub.tick();
    hub.setOverlay('freeze');
    await hub.tick();
    const frozenScore = msgs.at(-1)!.rows.find((r) => r.code === 'AA')!.score;
    events.counts = counts({ AA: { 12: 5 } });
    hub.markDirty();
    await hub.tick();
    expect(msgs.at(-1)!.rows.find((r) => r.code === 'AA')!.score).toBe(frozenScore);
    expect(msgs.at(-1)!.overlay).toBe('freeze');
    hub.setOverlay(null);
    await hub.tick();
    expect(msgs.at(-1)!.rows.find((r) => r.code === 'AA')!.score).toBe(60);
    unsub();
  });

  it('финал: старт фиксирует raw, кадры идут на каждом тике до t=1', async () => {
    const { hub, events, clock } = setup({ features: { equalize: true } });
    events.counts = counts({ AA: { 10: 1 }, BB: { 2: 1 } });
    const { msgs, unsub } = await collect(hub);
    await hub.startFinale(1);
    const n0 = msgs.length;
    for (let i = 0; i < 5; i++) { clock.advance(250); await hub.tick(); }
    expect(msgs.length).toBeGreaterThan(n0 + 3);
    const last = msgs.at(-1)!;
    expect(last).toMatchObject({ phase: 'finale', scene: 'finale', mode: 'equalize' });
    expect(last.finaleT).toBe(1);
    expect(last.rows.every((r) => r.score === 10)).toBe(true);
    unsub();
  });

  it('лимит подписчиков и остановка таймера без подписчиков', async () => {
    const { hub } = setup({}, { max: 1 });
    const a = await hub.subscribe(() => {});
    expect(a).not.toBeNull();
    expect(await hub.subscribe(() => {})).toBeNull();
    expect(hub.subscribers).toBe(1);
    a!();
    expect(hub.subscribers).toBe(0);
  });

  it('нет активного события — тишина, без ошибок', async () => {
    const events = new MemoryEventStore(null);
    const hub = new StreamHub({ events });
    const msgs: BoardMessage[] = [];
    const u = await hub.subscribe((m) => msgs.push(m));
    await hub.tick();
    expect(msgs).toEqual([]);
    u!();
  });
});

describe('GET /api/stream (SSE)', () => {
  it('отдаёт text/event-stream: snapshot, затем frame после голоса', async () => {
    const events = new MemoryEventStore(view());
    const hub = new StreamHub({ events, tickMs: 30, viewRefreshMs: 1, refreshMs: 1 });
    const app = buildApp({
      store: new MemoryBallotStore(null, new Map()), verifyChallenge: async () => true, deviceHashSecret: 'test-secret',
      checkDb: async () => true, stream: hub,
    });
    await app.listen({ port: 0, host: '127.0.0.1' });
    const port = (app.server.address() as { port: number }).port;
    const ctl = new AbortController();
    const r = await fetch(`http://127.0.0.1:${port}/api/stream`, { signal: ctl.signal });
    expect(r.headers.get('content-type')).toContain('text/event-stream');
    const reader = r.body!.getReader();
    const dec = new TextDecoder();
    let buf = '';
    const until = async (needle: string) => {
      const t0 = Date.now();
      while (!buf.includes(needle)) {
        if (Date.now() - t0 > 3000) throw new Error(`нет «${needle}» в потоке: ${buf}`);
        const { value } = await reader.read();
        buf += dec.decode(value);
      }
    };
    await until('event: snapshot');
    expect(buf).toContain('retry: 2000');
    events.counts = counts({ BB: { 12: 2 } });
    hub.markDirty();
    await until('event: frame');
    const data = JSON.parse(buf.split('event: frame\ndata: ')[1]!.split('\n')[0]!);
    expect(data.rows[0]).toMatchObject({ code: 'BB', score: 24, rank: 1 });
    ctl.abort();
    await new Promise((r2) => setTimeout(r2, 100));
    expect(hub.subscribers).toBe(0);
    await app.close();
  });
});
