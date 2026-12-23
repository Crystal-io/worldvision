import type { BallotOutcome } from './types.js';

export interface RetryOptions {
  /** Паузы между попытками, мс. Длина = число повторов. */
  delaysMs: number[];
  sleep: (ms: number) => Promise<void>;
  onAttempt?: (n: number) => void;
}

export const DEFAULT_DELAYS = [1000, 2000, 4000, 8000, 8000];

/**
 * Отправка с повторами (US-109). Повторяем при обрыве сети, ответах 5xx и 429 (с учётом Retry-After, не дольше 10 с).
 * Остальные отказы окончательны. voteId у всех попыток один, поэтому в журнале будет одна запись.
 */
export async function sendWithRetry(attempt: () => Promise<BallotOutcome>, o: RetryOptions): Promise<BallotOutcome> {
  let last: BallotOutcome = { kind: 'network' };
  for (let n = 0; n <= o.delaysMs.length; n++) {
    o.onAttempt?.(n + 1);
    last = await attempt();
    const retryable = last.kind === 'network' || (last.kind === 'rejected' && (last.httpStatus >= 500 || last.httpStatus === 429));
    if (!retryable || n === o.delaysMs.length) return last;
    const wait = last.kind === 'rejected' && last.retryAfterSec ? Math.min(last.retryAfterSec * 1000, 10_000) : o.delaysMs[n]!;
    await o.sleep(wait);
  }
  return last;
}
