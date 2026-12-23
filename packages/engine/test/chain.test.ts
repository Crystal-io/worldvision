import { describe, it, expect } from 'vitest';
import { GENESIS_HASH, hashBallot, verifyChain, canonical, pointsFor, DEFAULT_SCORING } from '../src/index.js';
import type { Ballot, ChainedBallot } from '../src/index.js';

const mk = (n: number): Ballot => ({
  voteId: `v${n}`, eventId: 'e', roundId: 'r', channel: 'venue', source: 'audience',
  deviceHash: `d${n}`, picks: pointsFor(['a', 'b', 'c', 'd', 'e'], DEFAULT_SCORING),
});
const build = (n: number): ChainedBallot[] => {
  const out: ChainedBallot[] = [];
  let prev = GENESIS_HASH;
  for (let i = 0; i < n; i++) {
    const b = mk(i);
    const hash = hashBallot(prev, b);
    out.push({ ballot: b, prevHash: prev, hash });
    prev = hash;
  }
  return out;
};

describe('hash chain', () => {
  it('целая цепочка проходит проверку', () => expect(verifyChain(build(20))).toBe(-1));
  it('подмена бюллетеня обнаруживается', () => {
    const c = build(10);
    c[4]!.ballot.picks[0]!.points = 99;
    expect(verifyChain(c)).toBe(4);
  });
  it('удаление записи обнаруживается', () => {
    const c = build(10);
    c.splice(3, 1);
    expect(verifyChain(c)).toBe(3);
  });
  it('canonical не зависит от порядка ключей', () =>
    expect(canonical({ b: 1, a: [2, { d: 1, c: 2 }] })).toBe(canonical({ a: [2, { c: 2, d: 1 }], b: 1 })));
});
