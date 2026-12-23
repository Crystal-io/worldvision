import { describe, it, expect } from 'vitest';
import fc from 'fast-check';
import { display } from '../src/index.js';

const rawArb = fc.array(fc.integer({ min: 0, max: 5000 }), { minLength: 1, maxLength: 100 });
const cfg = { equalize: true, strategy: 'converge_to_max' as const };

describe('display', () => {
  it('t=0 → display == raw', () =>
    fc.assert(fc.property(rawArb, (raw) => { expect(display(raw, 'finale', 0, cfg)).toEqual(raw); })));

  it('t=1 → все равны target (максимуму)', () =>
    fc.assert(
      fc.property(rawArb, (raw) => {
        const out = display(raw, 'finale', 1, cfg);
        expect(new Set(out)).toEqual(new Set([Math.max(...raw)]));
      }),
    ));

  it('converge_to_max: значения не убывают по t', () =>
    fc.assert(
      fc.property(rawArb, fc.double({ min: 0, max: 1, noNaN: true }), fc.double({ min: 0, max: 1, noNaN: true }), (raw, a, b) => {
        const [t1, t2] = a <= b ? [a, b] : [b, a];
        const x = display(raw, 'finale', t1, cfg);
        const y = display(raw, 'finale', t2, cfg);
        x.forEach((v, i) => expect(y[i]!).toBeGreaterThanOrEqual(v));
      }),
    ));

  it('equalize=false → всегда raw', () =>
    fc.assert(
      fc.property(rawArb, fc.double({ min: 0, max: 1, noNaN: true }), (raw, t) => {
        expect(display(raw, 'finale', t, { ...cfg, equalize: false })).toEqual(raw);
      }),
    ));

  it('phase=live → raw при любом t', () =>
    fc.assert(fc.property(rawArb, (raw) => { expect(display(raw, 'live', 0.7, cfg)).toEqual(raw); })));

  it('fixed_target без target — ошибка; с target — сходится к нему', () => {
    expect(() => display([1, 2], 'finale', 0.5, { equalize: true, strategy: 'fixed_target' })).toThrow();
    expect(display([1, 2], 'finale', 1, { equalize: true, strategy: 'fixed_target', target: 100 })).toEqual([100, 100]);
  });

  it('детерминирован', () =>
    fc.assert(fc.property(rawArb, (raw) => { expect(display(raw, 'finale', 0.37, cfg)).toEqual(display(raw, 'finale', 0.37, cfg)); })));
});
