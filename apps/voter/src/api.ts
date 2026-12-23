import type { BallotOutcome, EventPublic } from './types.js';

export type Fetch = typeof fetch;

/** Состояние события. null — активного события нет (404). Бросает при сетевой ошибке. */
export async function fetchEvent(deviceId: string, code: string | null, lang: string, f: Fetch = fetch): Promise<EventPublic | null> {
  const url = '/api/event' + (code ? `?c=${encodeURIComponent(code)}` : '');
  const r = await f(url, { headers: { 'X-Device-Id': deviceId, 'Accept-Language': lang } });
  if (r.status === 404) return null;
  if (!r.ok) throw new Error(`event ${r.status}`);
  return (await r.json()) as EventPublic;
}

export async function postBallot(
  p: { deviceId: string; token: string; voteId: string; sentAt: string; codes: string[] },
  f: Fetch = fetch,
): Promise<BallotOutcome> {
  let r: Response;
  try {
    r = await f('/api/ballots', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Device-Id': p.deviceId, 'X-Turnstile-Token': p.token },
      body: JSON.stringify({ voteId: p.voteId, sentAt: p.sentAt, picks: p.codes.map((code) => ({ code })) }),
    });
  } catch {
    return { kind: 'network' };
  }
  const body = (await r.json().catch(() => ({}))) as Record<string, any>;
  if (r.ok) return { kind: 'ok', status: body.status === 'duplicate' ? 'duplicate' : 'accepted', votedCount: body.votedCount ?? null };
  const retry = Number(r.headers.get('Retry-After'));
  return {
    kind: 'rejected',
    httpStatus: r.status,
    code: String(body.code ?? 'unknown'),
    message: String(body.message ?? ''),
    details: body.details,
    ...(retry > 0 ? { retryAfterSec: retry } : {}),
  };
}
