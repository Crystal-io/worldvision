import type { Ballot, Pick, ScoringConfig } from './types.js';

export const DEFAULT_SCALE = [12, 10, 8, 7, 6, 5, 4, 3, 2, 1];

export const DEFAULT_SCORING: ScoringConfig = {
  picksPerBallot: 5,
  scale: DEFAULT_SCALE,
  allowPartial: false,
};

/** Возвращает список ошибок конфигурации (пустой = валидна). ARCHITECTURE §4.2. */
export function validateScoringConfig(c: ScoringConfig): string[] {
  const errors: string[] = [];
  if (!Number.isInteger(c.picksPerBallot) || c.picksPerBallot < 1 || c.picksPerBallot > 10) {
    errors.push('picksPerBallot должно быть целым числом 1–10');
  }
  if (c.scale.length < c.picksPerBallot) errors.push('длина scale меньше picksPerBallot');
  if (c.scale.some((p) => !Number.isFinite(p) || p < 0)) errors.push('scale: баллы должны быть неотрицательными');
  for (let i = 1; i < c.scale.length; i++) {
    if (c.scale[i]! > c.scale[i - 1]!) errors.push('scale должна не возрастать');
  }
  return errors;
}

/** Баллы за выбранных участников по местам; ids — упорядоченный список. */
export function pointsFor(ids: string[], c: ScoringConfig): Pick[] {
  return ids.map((contestantId, i) => ({ contestantId, points: c.scale[i]! }));
}

export type BallotError = 'too_few' | 'too_many' | 'duplicate' | 'unknown_contestant';

/** Проверка выбора зрителя до записи (ARCHITECTURE §4.2). */
export function validatePicks(
  ids: string[],
  c: ScoringConfig,
  activeContestants: ReadonlySet<string>,
): BallotError | null {
  if (ids.length > c.picksPerBallot) return 'too_many';
  if (ids.length === 0 || (!c.allowPartial && ids.length !== c.picksPerBallot)) return 'too_few';
  if (new Set(ids).size !== ids.length) return 'duplicate';
  if (ids.some((id) => !activeContestants.has(id))) return 'unknown_contestant';
  return null;
}

export type { Ballot };
