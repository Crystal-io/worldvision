import type { Phase, PresentationConfig } from './types.js';

export const easeInOutCubic = (t: number): number =>
  t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;

export function finaleTarget(raw: readonly number[], c: PresentationConfig): number {
  if (c.target !== undefined) return c.target;
  switch (c.strategy) {
    case 'converge_to_max':
      return raw.length ? Math.max(...raw) : 0;
    case 'converge_to_mean':
      return raw.length ? Math.round(raw.reduce((s, x) => s + x, 0) / raw.length) : 0;
    case 'fixed_target':
      throw new Error('fixed_target требует config.target');
  }
}

/**
 * Чистая функция показа (ARCHITECTURE §5).
 * live или equalize=false → display ≡ raw.
 * finale: display_i(t) = round(raw_i + ease(t) * (target - raw_i)), t ∈ [0,1].
 */
export function display(
  raw: readonly number[],
  phase: Phase,
  t: number,
  c: PresentationConfig,
): number[] {
  if (phase === 'live' || !c.equalize) return [...raw];
  const tt = Math.min(1, Math.max(0, t));
  const target = finaleTarget(raw, c);
  if (tt >= 1) return raw.map(() => target);
  const k = easeInOutCubic(tt);
  return raw.map((r) => Math.round(r + k * (target - r)));
}
