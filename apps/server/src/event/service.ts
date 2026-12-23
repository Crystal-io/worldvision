import { deviceHash } from '../device-hash.js';
import type { EventStore, EventView } from './types.js';

export interface PublicEvent {
  eventId: string;
  name: string;
  window: { status: string; opensAt: string | null; closesAt: string | null; graceSec: number };
  scoring: { scale: number[]; picksPerBallot: number; allowPartial: boolean };
  locales: string[];
  texts: Record<string, string>;
  preselect: string | null;
  voted: boolean;
  contestants: { code: string; country: string; name: string | null; photoUrl: string | null; flag?: string; order: number }[];
}

export interface EventDeps {
  events: EventStore;
  deviceHashSecret: string;
  /** База для фото: photoUrl = base + '/' + photo_key. Без неё фото не отдаются. */
  photoBaseUrl?: string;
  /** Кэш общего представления события на N мс (пик: ~1000 зрителей открывают страницу разом). */
  viewCacheMs?: number;
  now?: () => number;
}

export interface EventQuery {
  c?: string;
  acceptLanguage?: string;
  deviceId?: string;
}

/** Выбирает язык из Accept-Language среди поддерживаемых; иначе первый из списка. */
export function pickLocale(header: string | undefined, locales: string[]): string {
  const wanted = (header ?? '')
    .split(',')
    .map((p) => p.trim().split(';')[0]!.toLowerCase().split('-')[0]!)
    .filter(Boolean);
  for (const w of wanted) {
    const hit = locales.find((l) => l.toLowerCase() === w);
    if (hit) return hit;
  }
  return locales[0]!;
}

/** URL фото при действующем согласии; иначе null (нейтральный аватар). */
export function contestantPhotoUrl(x: { photoKey: string | null; photoConsent: boolean }, base?: string): string | null {
  const b = base?.replace(/\/+$/, '');
  return x.photoConsent && x.photoKey && b ? `${b}/${encodeURI(x.photoKey)}` : null;
}

/** Чистая сборка публичного ответа. Имя и фото — только при действующем согласии (D-20, CN-01). */
export function buildPublicEvent(v: EventView, q: EventQuery, voted: boolean, photoBaseUrl?: string): PublicEvent {
  const cfg = v.config ?? {};
  const picks = cfg.scoring?.picksPerBallot ?? 5;
  const scale: number[] = cfg.scoring?.scale ?? [12, 10, 8, 7, 6, 5, 4, 3, 2, 1];
  const locales: string[] = Array.isArray(cfg.locales) && cfg.locales.length ? cfg.locales : ['ru'];
  const lang = pickLocale(q.acceptLanguage, locales);
  const texts = cfg.texts?.[lang];
  const base = photoBaseUrl;
  const list = [...v.contestants].sort((a, b) => a.order - b.order);
  return {
    eventId: v.eventId,
    name: v.name,
    window: {
      status: v.windowStatus,
      opensAt: v.opensAt?.toISOString() ?? null,
      closesAt: v.closesAt?.toISOString() ?? null,
      graceSec: cfg.voting?.graceSec ?? 5,
    },
    scoring: { scale: scale.slice(0, picks), picksPerBallot: picks, allowPartial: cfg.scoring?.allowPartial ?? false },
    locales,
    texts: texts && typeof texts === 'object' ? texts : {},
    preselect: q.c && list.some((x) => x.code === q.c) ? q.c : null,
    voted,
    contestants: list.map((x) => ({
      code: x.code,
      country: x.country,
      name: x.nameConsent ? x.name : null,
      photoUrl: contestantPhotoUrl(x, base),
      ...(x.flag ? { flag: x.flag } : {}),
      order: x.order,
    })),
  };
}

export function createEventService(deps: EventDeps) {
  const ttl = deps.viewCacheMs ?? 1000;
  const now = deps.now ?? Date.now;
  let cached: { at: number; view: EventView | null } | null = null;
  let inflight: Promise<EventView | null> | null = null;

  const load = async (): Promise<EventView | null> => {
    if (ttl > 0 && cached && now() - cached.at < ttl) return cached.view;
    if (inflight) return inflight; // одновременные запросы делят один запрос к БД
    inflight = deps.events.getEventView().then((view) => {
      cached = { at: now(), view };
      return view;
    }).finally(() => { inflight = null; });
    return inflight;
  };

  return async (q: EventQuery): Promise<PublicEvent | null> => {
    const view = await load();
    if (!view) return null;
    const voted = q.deviceId ? await deps.events.hasVoted(view, deviceHash(deps.deviceHashSecret, q.deviceId)) : false;
    return buildPublicEvent(view, q, voted, deps.photoBaseUrl);
  };
}
