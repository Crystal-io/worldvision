import { describe, expect, it } from 'vitest';
import { applyMessage, backoffMs, clock, isTogether, layout, mosaic, moves, points, rotate, shuffle, remainingMs, initialState, parseMessage, rowLabel, viewOf, winners } from '../src/logic';
import type { BoardMessage, Row } from '../src/types';

const row = (code: string, rank: number, name: string | null = null): Row => ({ code, rank, score: 0, name, photoUrl: null });
const msg = (over: Partial<BoardMessage> = {}): BoardMessage => ({
  type: 'frame', seq: 1, ts: '', mode: 'real', phase: 'live', scene: 'board', overlay: null, finaleT: null, banner: null, rows: [], qr: null, topN: 10, ...over,
});

describe('parseMessage', () => {
  it('разбирает snapshot и frame', () => {
    expect(parseMessage('frame', JSON.stringify(msg({ seq: 5 })))?.seq).toBe(5);
    expect(parseMessage('snapshot', JSON.stringify(msg()))?.type).toBe('snapshot');
  });
  it('мусор и чужие события → null', () => {
    expect(parseMessage('frame', '{oops')).toBeNull();
    expect(parseMessage('frame', '{"seq":1}')).toBeNull();
    expect(parseMessage('error', JSON.stringify(msg()))).toBeNull();
  });
});

describe('applyMessage', () => {
  it('старый frame игнорируется, snapshot заменяет всегда', () => {
    let s = applyMessage(initialState, msg({ seq: 5 }));
    expect(s.link).toBe('live');
    expect(applyMessage(s, msg({ seq: 4 })).msg?.seq).toBe(5);
    s = applyMessage(s, msg({ type: 'snapshot', seq: 1 }));
    expect(s.msg?.seq).toBe(1);
  });
});

describe('viewOf', () => {
  it('сцены и оверлеи', () => {
    expect(viewOf(null)).toBe('title');
    expect(viewOf(msg({ scene: 'idle' }))).toBe('title');
    expect(viewOf(msg({ scene: 'board' }))).toBe('board');
    expect(viewOf(msg({ scene: 'fight' }))).toBe('board');
    expect(viewOf(msg({ scene: 'winner' }))).toBe('winner');
    expect(viewOf(msg({ overlay: 'blackout' }))).toBe('black');
    expect(viewOf(msg({ overlay: 'emergency', scene: 'board' }))).toBe('emergency');
    expect(viewOf(msg({ overlay: 'freeze' }))).toBe('board');
  });
});

describe('утилиты', () => {
  it('rowLabel: без согласия — код', () => {
    expect(rowLabel(row('UA', 1, 'Аня'))).toBe('Аня');
    expect(rowLabel(row('UA', 1))).toBe('UA');
  });
  it('winners: ничья за 1-е место', () => {
    expect(winners([row('A', 1), row('B', 1), row('C', 3)]).map((r) => r.code)).toEqual(['A', 'B']);
  });
  it('backoff растёт и ограничен 8 с', () => {
    expect([0, 1, 2, 3, 4, 9].map(backoffMs)).toEqual([1000, 2000, 4000, 8000, 8000, 8000]);
  });
});

describe('экранный QR', () => {
  it('сцена qr без данных QR показывает заставку, с данными — QR', () => {
    expect(viewOf(msg({ scene: 'qr' }))).toBe('board');
    expect(viewOf(msg({ scene: 'qr', qr: { url: 'https://v.org/', closeAt: null, voted: null, caption: null } }))).toBe('qr');
    expect(viewOf(msg({ scene: 'qr', overlay: 'blackout', qr: { url: 'https://v.org/', closeAt: null, voted: null, caption: null } }))).toBe('black');
  });
  it('таймер не зависит от того, насколько часы экрана уходят от серверных', () => {
    const serverNow = Date.parse('2026-12-24T20:00:00Z');
    const closeAt = new Date(serverNow + 90_000).toISOString();
    // часы экрана убежали на час вперёд
    const skew = 3_600_000;
    const receivedAt = serverNow + skew + 40; // 40 мс сетевой задержки
    expect(remainingMs(closeAt, new Date(serverNow).toISOString(), receivedAt, receivedAt)).toBeCloseTo(90_000 + 40, -2);
    expect(remainingMs(closeAt, new Date(serverNow).toISOString(), receivedAt, receivedAt + 30_000)).toBeCloseTo(60_000 + 40, -2);
    // и отстали на 5 минут
    const r2 = serverNow - 300_000;
    expect(remainingMs(closeAt, new Date(serverNow).toISOString(), r2, r2 + 10_000)).toBe(80_000);
  });
  it('clock: м:сс, округление вверх, не уходит в минус', () => {
    expect(clock(90_000)).toBe('1:30');
    expect(clock(59_001)).toBe('1:00');
    expect(clock(9_100)).toBe('0:10');
    expect(clock(0)).toBe('0:00');
    expect(clock(-5000)).toBe('0:00');
  });
  it('applyMessage запоминает момент получения', () => {
    expect(applyMessage(initialState, msg({ seq: 3 }), 12345).at).toBe(12345);
  });
});

describe('Top-N и перестановки (S-25)', () => {
  const rows = Array.from({ length: 25 }, (_, i) => row(`C${i}`, i + 1));
  it('первые N крупно, остальные страницами по кругу — каждый показан', () => {
    const a = layout(rows, 10, 0);
    expect(a.top).toHaveLength(10);
    expect(a.pages).toBe(2);
    expect([...a.top, ...a.rest, ...layout(rows, 10, 1).rest].map((r) => r.code)).toEqual(rows.map((r) => r.code));
    expect(layout(rows, 10, 2).rest).toEqual(a.rest);
  });
  it('без topN или когда строк меньше — листать нечего', () => {
    expect(layout(rows, undefined, 3).top).toHaveLength(25);
    expect(layout(rows.slice(0, 4), 10, 3)).toMatchObject({ pages: 0, rest: [] });
  });
  it('перестановки: вверх, вниз, новые строки не подсвечиваются', () => {
    const prev = new Map([['A', 2], ['B', 1]]);
    expect([...moves(prev, [row('A', 1), row('B', 2), row('C', 3)])]).toEqual([['A', 'up'], ['B', 'down']]);
  });
});

describe('финал «все вместе»', () => {
  it('включается только в режиме уравнивания и после его конца', () => {
    const done = { mode: 'equalize' as const, phase: 'finale' as const, finaleT: 1, rows: [row('A', 1), row('B', 1)] };
    expect(isTogether(msg(done))).toBe(true);
    expect(isTogether(msg({ ...done, finaleT: 0.5 }))).toBe(false);
    expect(isTogether(msg({ ...done, mode: 'real' }))).toBe(false);
  });
  it('мест столько же, сколько участников, все разные и внутри поля', () => {
    for (const n of [2, 12, 37, 100]) {
      const { slots } = mosaic(n);
      expect(new Set(slots.map((s) => `${s.x}:${s.y}`)).size).toBe(n);
      expect(slots.every((s) => s.x > 0 && s.x < 100 && s.y > 0 && s.y < 100)).toBe(true);
    }
  });
  it('перемешивание никого не теряет', () => {
    expect(shuffle([1, 2, 3, 4, 5]).sort()).toEqual([1, 2, 3, 4, 5]);
  });
  it('смена мест: переезжают только выбранные, места не теряются и не двоятся', () => {
    const out = rotate([0, 1, 2, 3, 4], [1, 3, 4]);
    expect(out).toEqual([0, 3, 2, 4, 1]);
  });
  it('склонение баллов', () => {
    expect([1, 2, 5, 11, 12, 21, 92].map(points)).toEqual(['1 балл', '2 балла', '5 баллов', '11 баллов', '12 баллов', '21 балл', '92 балла']);
  });
});
