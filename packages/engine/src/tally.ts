import type { Ballot, TallyRow } from './types.js';

/** id → (баллы → сколько раз участник получил именно эти баллы). Компактный агрегат вместо списка бюллетеней. */
export type PointCounts = ReadonlyMap<string, ReadonlyMap<number, number>>;

/**
 * Ранжирование по агрегату. Ничья — как в Eurovision (D-24):
 * больше бюллетеней с высшим баллом, затем со следующим и т. д.;
 * при полном равенстве — одинаковое место (1, 1, 3).
 */
export function rankCounts(contestantIds: readonly string[], counts: PointCounts): TallyRow[] {
  const totals = new Map<string, number>();
  const distinct = new Set<number>();
  for (const id of contestantIds) {
    let sum = 0;
    for (const [points, n] of counts.get(id) ?? []) {
      sum += points * n;
      distinct.add(points);
    }
    totals.set(id, sum);
  }
  const levels = [...distinct].sort((a, b) => b - a);
  const vec = (id: string) => levels.map((l) => counts.get(id)?.get(l) ?? 0);

  const cmp = (a: string, b: string): number => {
    const d = totals.get(b)! - totals.get(a)!;
    if (d !== 0) return d;
    const va = vec(a);
    const vb = vec(b);
    for (let i = 0; i < va.length; i++) if (va[i] !== vb[i]) return vb[i]! - va[i]!;
    return 0;
  };

  const sorted = [...contestantIds].sort((a, b) => cmp(a, b) || (a < b ? -1 : a > b ? 1 : 0));
  const rows: TallyRow[] = [];
  sorted.forEach((id, i) => {
    const prev = rows[i - 1];
    const place = prev && cmp(prev.contestantId, id) === 0 ? prev.place : i + 1;
    rows.push({ contestantId: id, total: totals.get(id)!, place });
  });
  return rows;
}

/** Подсчёт по бюллетеням без карантина. */
export function tally(ballots: readonly Ballot[], contestantIds: readonly string[]): TallyRow[] {
  const counts = new Map<string, Map<number, number>>();
  const known = new Set(contestantIds);
  for (const b of ballots) {
    for (const p of b.picks) {
      if (!known.has(p.contestantId)) continue;
      const m = counts.get(p.contestantId) ?? new Map<number, number>();
      m.set(p.points, (m.get(p.points) ?? 0) + 1);
      counts.set(p.contestantId, m);
    }
  }
  return rankCounts(contestantIds, counts);
}
