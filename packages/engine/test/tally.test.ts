import { describe, it, expect } from 'vitest';
import { tally, rankCounts, pointsFor, DEFAULT_SCORING, validatePicks, validateScoringConfig } from '../src/index.js';
import type { Ballot } from '../src/index.js';

const ballot = (n: number, ids: string[]): Ballot => ({
  voteId: `v${n}`, eventId: 'e', roundId: 'r', channel: 'venue', source: 'audience',
  deviceHash: `d${n}`, picks: pointsFor(ids, DEFAULT_SCORING),
});

describe('scoring', () => {
  it('Топ-5 даёт 12-10-8-7-6', () => {
    expect(pointsFor(['a', 'b', 'c', 'd', 'e'], DEFAULT_SCORING).map((p) => p.points)).toEqual([12, 10, 8, 7, 6]);
  });
  it('конфигурация по умолчанию валидна, битая — нет', () => {
    expect(validateScoringConfig(DEFAULT_SCORING)).toEqual([]);
    expect(validateScoringConfig({ ...DEFAULT_SCORING, picksPerBallot: 11 }).length).toBeGreaterThan(0);
    expect(validateScoringConfig({ ...DEFAULT_SCORING, scale: [1, 2, 3, 4, 5] }).length).toBeGreaterThan(0);
  });
  it('validatePicks', () => {
    const act = new Set(['a', 'b', 'c', 'd', 'e', 'f']);
    expect(validatePicks(['a', 'b', 'c', 'd', 'e'], DEFAULT_SCORING, act)).toBeNull();
    expect(validatePicks(['a', 'b'], DEFAULT_SCORING, act)).toBe('too_few');
    expect(validatePicks(['a', 'b'], { ...DEFAULT_SCORING, allowPartial: true }, act)).toBeNull();
    expect(validatePicks(['a', 'a', 'c', 'd', 'e'], DEFAULT_SCORING, act)).toBe('duplicate');
    expect(validatePicks(['a', 'b', 'c', 'd', 'x'], DEFAULT_SCORING, act)).toBe('unknown_contestant');
    expect(validatePicks(['a', 'b', 'c', 'd', 'e', 'f'], DEFAULT_SCORING, act)).toBe('too_many');
  });
});

describe('tally', () => {
  const ids = ['a', 'b', 'c', 'd', 'e', 'f'];
  it('суммирует баллы и ранжирует', () => {
    const r = tally([ballot(1, ['a', 'b', 'c', 'd', 'e']), ballot(2, ['a', 'c', 'b', 'd', 'e'])], ids);
    expect(r[0]).toEqual({ contestantId: 'a', total: 24, place: 1 });
    expect(r.find((x) => x.contestantId === 'f')!.total).toBe(0);
  });
  it('ничья по сумме: больше высших баллов выигрывает', () => {
    // a: 12+6=18, b: 10+8=18; у a есть «12» → a выше
    const r = tally([ballot(1, ['a', 'b', 'x1', 'x2', 'x3']), ballot(2, ['f', 'c', 'b', 'd', 'a'])], [...ids, 'x1', 'x2', 'x3']);
    const a = r.find((x) => x.contestantId === 'a')!;
    const b = r.find((x) => x.contestantId === 'b')!;
    expect(a.total).toBe(18);
    expect(b.total).toBe(18);
    expect(a.place).toBeLessThan(b.place);
  });
  it('полная ничья даёт равное место', () => {
    const r = tally([ballot(1, ['a', 'b', 'c', 'd', 'e']), ballot(2, ['b', 'a', 'c', 'd', 'e'])], ids);
    // a: 12+10, b: 10+12 → ровно одинаково и по вектору → place 1,1; затем c
    expect(r[0]!.place).toBe(1);
    expect(r[1]!.place).toBe(1);
    expect(r[2]!.place).toBe(3);
  });
});

describe('rankCounts', () => {
  it('даёт тот же результат, что и tally по бюллетеням', () => {
    const ids = ['a', 'b', 'c'];
    const bs = [ballot(1, ['a', 'b', 'c', 'x', 'y']), ballot(2, ['b', 'a', 'c', 'x', 'y']), ballot(3, ['b', 'c', 'a', 'x', 'y'])];
    const counts = new Map<string, Map<number, number>>();
    for (const b of bs) for (const p of b.picks) {
      if (!ids.includes(p.contestantId)) continue;
      const m = counts.get(p.contestantId) ?? new Map<number, number>();
      m.set(p.points, (m.get(p.points) ?? 0) + 1);
      counts.set(p.contestantId, m);
    }
    expect(rankCounts(ids, counts)).toEqual(tally(bs, ids));
  });
});
