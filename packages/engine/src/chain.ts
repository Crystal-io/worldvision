import { createHash } from 'node:crypto';
import type { Ballot } from './types.js';

export const GENESIS_HASH = '0'.repeat(64);

/** Каноническая сериализация: ключи отсортированы, без пробелов. */
export function canonical(value: unknown): string {
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']';
  if (value && typeof value === 'object') {
    const o = value as Record<string, unknown>;
    return (
      '{' +
      Object.keys(o)
        .sort()
        .map((k) => JSON.stringify(k) + ':' + canonical(o[k]))
        .join(',') +
      '}'
    );
  }
  return JSON.stringify(value);
}

/** hash = SHA-256(prev_hash ‖ canonical(ballot + picks)) */
export function hashBallot(prevHash: string, ballot: Ballot): string {
  return createHash('sha256').update(prevHash + canonical(ballot)).digest('hex');
}

export interface ChainedBallot {
  ballot: Ballot;
  prevHash: string;
  hash: string;
}

/** Индекс первой нарушенной записи или -1, если цепочка цела. */
export function verifyChain(chain: readonly ChainedBallot[]): number {
  let prev = GENESIS_HASH;
  for (let i = 0; i < chain.length; i++) {
    const e = chain[i]!;
    if (e.prevHash !== prev || e.hash !== hashBallot(prev, e.ballot)) return i;
    prev = e.hash;
  }
  return -1;
}
