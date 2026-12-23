import { pointsFor, validatePicks } from '@worldvision/engine';
import { deviceHash } from '../device-hash.js';
import type { Limits } from '../rate-limit.js';
import type { ChallengeVerifier } from '../turnstile.js';
import type { BallotStore } from './types.js';

export type ErrorCode = 'window_not_open' | 'window_closed' | 'challenge_failed' | 'already_voted' | 'invalid_ballot' | 'validation' | 'rate_limited';

export type SubmitResult =
  | { ok: true; httpStatus: 200 | 201; body: { voteId: string; status: 'accepted' | 'duplicate'; votedCount: number | null } }
  | { ok: false; httpStatus: 403 | 409 | 422 | 429; retryAfterSec?: number; body: { code: ErrorCode; message: string; details?: Record<string, unknown> } };

export interface SubmitInput {
  body: unknown;
  deviceId: string | undefined;
  turnstileToken: string | undefined;
  /** IP клиента; за Cloudflare — из CF-Connecting-IP (определяет маршрут). */
  remoteIp?: string;
}

export interface SubmitDeps {
  store: BallotStore;
  verifyChallenge: ChallengeVerifier;
  deviceHashSecret: string;
  /** Лимиты запросов; без них проверка не выполняется (только тесты). */
  limits?: Limits;
  now?: () => Date;
}

/** Допуск на расхождение часов клиента при проверке sentAt (ARCHITECTURE §4.3). */
export const CLOCK_SKEW_MS = 2000;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const tooMany = (retryAfterSec: number, scope: 'ip' | 'device'): SubmitResult => ({
  ok: false,
  httpStatus: 429,
  retryAfterSec,
  body: { code: 'rate_limited', message: 'Слишком много запросов, повторите позже', details: { scope, retryAfterSec } },
});

const fail = (httpStatus: 403 | 409 | 422, code: ErrorCode, message: string, details?: Record<string, unknown>): SubmitResult => ({
  ok: false,
  httpStatus,
  body: { code, message, ...(details ? { details } : {}) },
});

export async function submitBallot(deps: SubmitDeps, input: SubmitInput): Promise<SubmitResult> {
  const now = (deps.now ?? (() => new Date()))();

  // 0. Лимит по IP — до любой работы (дешёвая защита от шторма запросов)
  if (deps.limits) {
    const d = deps.limits.ip.check(input.remoteIp ?? 'unknown');
    if (!d.allowed) return tooMany(d.retryAfterSec, 'ip');
  }

  // 1. Форма запроса
  const b = input.body as { voteId?: unknown; sentAt?: unknown; picks?: unknown } | null;
  if (!b || typeof b !== 'object') return fail(422, 'validation', 'Тело запроса должно быть JSON-объектом');
  if (typeof b.voteId !== 'string' || !UUID.test(b.voteId)) return fail(422, 'validation', 'voteId должен быть UUID');
  const sentAt = typeof b.sentAt === 'string' ? new Date(b.sentAt) : null;
  if (!sentAt || Number.isNaN(sentAt.getTime())) return fail(422, 'validation', 'sentAt должен быть датой ISO 8601');
  if (!Array.isArray(b.picks) || b.picks.length < 1 || b.picks.length > 10 ||
      !b.picks.every((p) => p && typeof p === 'object' && typeof (p as { code?: unknown }).code === 'string')) {
    return fail(422, 'validation', 'picks: массив из 1–10 объектов с полем code');
  }
  const codes = (b.picks as { code: string }[]).map((p) => p.code);
  const deviceId = input.deviceId;
  if (!deviceId || deviceId.length < 8 || deviceId.length > 128) {
    return fail(422, 'validation', 'Заголовок X-Device-Id обязателен (8–128 символов)');
  }

  // 1б. Лимит по устройству (повторы с тем же voteId при плохой сети укладываются в лимит)
  if (deps.limits) {
    const d = deps.limits.device.check(deviceHash(deps.deviceHashSecret, deviceId));
    if (!d.allowed) return tooMany(d.retryAfterSec, 'device');
  }

  // 2. Защита от ботов
  if (!input.turnstileToken || !(await deps.verifyChallenge(input.turnstileToken, input.remoteIp))) {
    return fail(403, 'challenge_failed', 'Проверка защиты не пройдена');
  }

  // 3. Событие и окно
  const ctx = await deps.store.getContext();
  if (!ctx || ctx.windowStatus === 'not_open') return fail(403, 'window_not_open', 'Голосование не открыто');
  if (ctx.windowStatus === 'closed') {
    const closedAt = ctx.closedAt;
    const inGrace = closedAt !== null &&
      now.getTime() <= closedAt.getTime() + ctx.graceSec * 1000 &&
      sentAt.getTime() <= closedAt.getTime() + CLOCK_SKEW_MS;
    if (!inGrace) return fail(403, 'window_closed', 'Голосование закрыто');
  }

  // 4. Правила бюллетеня
  const byCode = await deps.store.contestantsByCode(ctx.eventId);
  const unknown = codes.filter((c) => !byCode.has(c));
  if (unknown.length) return fail(422, 'invalid_ballot', 'Неизвестный участник', { reason: 'unknown_contestant', codes: unknown });
  const ids = codes.map((c) => byCode.get(c)!);
  const err = validatePicks(ids, ctx.scoring, new Set(byCode.values()));
  if (err) return fail(422, 'invalid_ballot', 'Бюллетень не соответствует правилам', { reason: err });

  // 5. Запись
  const res = await deps.store.insertBallot({
    voteId: b.voteId,
    eventId: ctx.eventId,
    roundId: ctx.roundId,
    deviceHash: deviceHash(deps.deviceHashSecret, deviceId),
    isTest: ctx.eventStatus === 'rehearsal',
    picks: pointsFor(ids, ctx.scoring),
  });
  if (res.kind === 'device_conflict') return fail(409, 'already_voted', 'Это устройство уже голосовало');
  return {
    ok: true,
    httpStatus: res.kind === 'accepted' ? 201 : 200,
    body: { voteId: b.voteId, status: res.kind, votedCount: ctx.showVotedCount ? res.votedCount : null },
  };
}
