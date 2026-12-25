import { unlink } from 'node:fs/promises';
import { join } from 'node:path';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { requireRole } from '../auth/routes.js';
import type { AuthService } from '../auth/service.js';
import type { AdminStore, ContestantInput, EventDetail, EventStatus } from './types.js';
import { lockedChanges, missingPrivacy, validateEventConfig } from './config.js';
import { STATUSES, checkTransition } from './lifecycle.js';
import { STRUCTURAL, parseConsent, parseContestantInput, parseContestantPatch } from './validate.js';

export interface AdminDeps {
  auth: AuthService;
  admin: AdminStore;
  /** Что-то изменилось и экраны должны это подхватить: смена статуса сбрасывает сцену и финал в памяти. */
  onChange?: (kind: 'status' | 'config' | 'contestants') => void;
  now?: () => Date;
  /** Каталог загруженных фотографий (как в PhotoDeps): без него файл стёртого фото не удаляется с диска. */
  photoDir?: string;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const err = (reply: FastifyReply, status: number, code: string, message: string, extra: Record<string, unknown> = {}) =>
  reply.code(status).send({ code, message, ...extra });
const obj = (b: unknown): Record<string, unknown> => (b && typeof b === 'object' && !Array.isArray(b) ? (b as Record<string, unknown>) : {});

const LOCKED = 'Состав и порядок участников нельзя менять после открытия голосования';
const FROZEN = 'Событие завершено: данные заморожены';

/**
 * Админка. Всё, что меняет данные, — только `admin`; режиссёр видит список участников.
 *  • Участники: структурные поля и добавление — пока окно не открывалось; имя/фото/флаг и согласия — всегда
 *    (отзыв согласия действует сразу, CN-05); у завершённого события участников менять нельзя, согласия можно.
 *  • Конфигурация: версии, защита от затирания (baseVersion), scoring.* и features.* заблокированы при открытом окне (BRQ-03a).
 *  • Статусы: draft → configured (при первом сохранении) → rehearsal → live → finished → archived, с проверками.
 */
export function registerAdmin(app: FastifyInstance, d: AdminDeps): void {
  const adminOnly = { preHandler: requireRole(d.auth, 'admin') };
  const readList = { preHandler: requireRole(d.auth, 'admin', 'director') };
  const now = d.now ?? (() => new Date());
  const actor = (req: FastifyRequest) => req.staff!.username;

  /** Событие, с которым работаем: ?event=<id> или рабочее по умолчанию. */
  const resolve = async (req: FastifyRequest, reply: FastifyReply, id?: string): Promise<EventDetail | null> => {
    const raw = id ?? (req.query as { event?: string } | undefined)?.event;
    if (raw !== undefined && !UUID.test(raw)) { err(reply, 404, 'not_found', 'Событие не найдено'); return null; }
    const evId = raw ?? (await d.admin.workingEventId());
    const ev = evId ? await d.admin.getEvent(evId) : null;
    if (!ev) err(reply, 404, evId ? 'not_found' : 'no_active_event', evId ? 'Событие не найдено' : 'Событий пока нет: создайте первое');
    return ev;
  };

  // ───────── события ─────────
  app.get('/api/admin/events', adminOnly, async (_req, reply) => {
    reply.header('Cache-Control', 'no-store');
    return { workingEventId: await d.admin.workingEventId(), items: (await d.admin.listEvents()).map((e) => ({ ...e, createdAt: e.createdAt.toISOString() })) };
  });

  app.post('/api/admin/events', adminOnly, async (req, reply) => {
    const b = obj(req.body);
    const name = typeof b.name === 'string' ? b.name.trim() : '';
    if (name.length < 1 || name.length > 120) return err(reply, 422, 'validation', 'name: от 1 до 120 символов');
    const c = validateEventConfig(b.config ?? {});
    if (!c.ok) return err(reply, 422, 'config_invalid', 'Конфигурация не прошла проверку', { errors: c.errors });
    const ev = await d.admin.createEvent(name, c.config, actor(req));
    d.onChange?.('config');
    return reply.code(201).send(present(ev));
  });

  app.get<{ Params: { id: string } }>('/api/admin/events/:id', adminOnly, async (req, reply) => {
    reply.header('Cache-Control', 'no-store');
    const ev = await resolve(req, reply, req.params.id);
    return ev ? present(ev) : reply;
  });

  app.patch<{ Params: { id: string } }>('/api/admin/events/:id', adminOnly, async (req, reply) => {
    const name = typeof obj(req.body).name === 'string' ? (obj(req.body).name as string).trim() : '';
    if (name.length < 1 || name.length > 120) return err(reply, 422, 'validation', 'name: от 1 до 120 символов');
    const ev = await resolve(req, reply, req.params.id);
    if (!ev) return reply;
    if (ev.status === 'finished' || ev.status === 'archived') return err(reply, 409, 'event_frozen', FROZEN);
    await d.admin.renameEvent(ev.id, name, actor(req));
    return present((await d.admin.getEvent(ev.id))!);
  });

  app.put<{ Params: { id: string }; Querystring: { baseVersion?: string } }>('/api/admin/events/:id/config', adminOnly, async (req, reply) => {
    const base = Number(req.query.baseVersion);
    if (!Number.isInteger(base) || base < 1) return err(reply, 422, 'validation', 'baseVersion: номер версии, которую вы правили');
    const ev = await resolve(req, reply, req.params.id);
    if (!ev) return reply;
    const c = validateEventConfig(req.body);
    if (!c.ok) return err(reply, 422, 'config_invalid', 'Конфигурация не прошла проверку', { errors: c.errors });
    const r = await d.admin.saveConfig(ev.id, c.config, base, actor(req), (cur) => {
      if (cur.status === 'finished' || cur.status === 'archived') return { code: 'event_frozen', message: 'Конфигурация завершённого события заморожена' };
      // у боевого события ссылку нельзя убрать задним числом
      if (cur.status === 'live') {
        const before = missingPrivacy(cur.config);
        const lost = missingPrivacy(c.config).filter((l) => !before.includes(l));
        if (lost.length) return { code: 'privacy_url_missing', message: `Боевому событию нужна ссылка на privacy notice: ${lost.join(', ')}` };
      }
      const closedLive = cur.status === 'live' && cur.windowStatus === 'closed';
      if (cur.windowStatus === 'open' || closedLive) {
        const changed = lockedChanges(cur.config, c.config);
        if (changed.length) return { code: 'window_open', message: `Нельзя менять ${changed.join(' и ')} ${cur.windowStatus === 'open' ? 'при открытом окне голосования' : 'после закрытия окна боевого события'}` };
      }
      return null;
    });
    if (!r.ok) {
      if (r.reason === 'not_found') return err(reply, 404, 'not_found', 'Событие не найдено');
      if (r.reason === 'version_conflict') return err(reply, 409, 'version_conflict', 'Конфигурацию уже изменили: обновите страницу', { currentVersion: r.currentVersion });
      return err(reply, 409, r.code!, r.message!);
    }
    d.onChange?.('config');
    return { version: r.version, status: r.status, config: c.config };
  });

  app.get<{ Params: { id: string } }>('/api/admin/events/:id/config/versions', adminOnly, async (req, reply) => {
    reply.header('Cache-Control', 'no-store');
    if (!UUID.test(req.params.id)) return err(reply, 404, 'not_found', 'Событие не найдено');
    const list = await d.admin.listVersions(req.params.id);
    if (!list) return err(reply, 404, 'not_found', 'Событие не найдено');
    return { items: list.map((v) => ({ ...v, ts: v.ts.toISOString() })) };
  });

  app.post<{ Params: { id: string } }>('/api/admin/events/:id/status', adminOnly, async (req, reply) => {
    const b = obj(req.body);
    if (typeof b.to !== 'string' || !(STATUSES as readonly string[]).includes(b.to)) return err(reply, 422, 'validation', `to: ${STATUSES.join(' | ')}`);
    const ev = await resolve(req, reply, req.params.id);
    if (!ev) return reply;
    const to = b.to as EventStatus;
    const v = checkTransition({
      from: ev.status, to, windowStatus: ev.windowStatus ?? 'not_open', activeContestants: ev.activeContestants,
      picksPerBallot: ev.config.scoring?.picksPerBallot ?? 5, allowPartial: ev.config.scoring?.allowPartial === true,
      liveBallots: ev.liveBallots, otherActive: ev.otherActive, confirmed: b.confirmed === true, confirmedTwice: b.confirmedTwice === true,
      missingPrivacy: missingPrivacy(ev.config),
    });
    if (!v.ok) return err(reply, v.code === 'confirm_required' ? 422 : 409, v.code, v.message);
    if (!(await d.admin.setStatus(ev.id, ev.status, to, actor(req), v.needsNewRound))) return err(reply, 409, 'invalid_transition', 'Статус уже изменили: обновите страницу');
    d.onChange?.('status');
    return present((await d.admin.getEvent(ev.id))!);
  });

  // ───────── участники ─────────
  app.get('/api/admin/contestants', readList, async (req, reply) => {
    reply.header('Cache-Control', 'no-store');
    const ev = await resolve(req, reply);
    if (!ev) return reply;
    return { event: { id: ev.id, name: ev.name, status: ev.status }, windowStatus: ev.windowStatus ?? 'not_open', items: await d.admin.listContestants(ev.id) };
  });

  app.post('/api/admin/contestants', { ...adminOnly, bodyLimit: 128 * 1024 }, async (req, reply) => {
    const body = req.body;
    if (!Array.isArray(body) || body.length < 1 || body.length > 200) return err(reply, 422, 'validation', 'Нужен массив из 1–200 участников');
    const items: ContestantInput[] = [];
    for (const [i, raw] of body.entries()) {
      const r = parseContestantInput(raw);
      if (!r.ok) return err(reply, 422, 'validation', `Участник №${i + 1}: ${r.error}`);
      items.push(r.value);
    }
    const dup = items.map((x) => x.code).filter((c, i, a) => a.indexOf(c) !== i);
    if (dup.length) return err(reply, 422, 'code_duplicate', `Код повторяется в запросе: ${[...new Set(dup)].join(', ')}`, { codes: [...new Set(dup)] });
    const ev = await resolve(req, reply);
    if (!ev) return reply;
    if (ev.status === 'finished' || ev.status === 'archived') return err(reply, 409, 'event_frozen', FROZEN);
    if ((ev.windowStatus ?? 'not_open') !== 'not_open') return err(reply, 409, 'window_started', LOCKED);
    const r = await d.admin.createContestants(ev.id, items, actor(req));
    if (!r.ok) return err(reply, 422, 'code_taken', `Код уже занят: ${r.taken.join(', ')}`, { codes: r.taken });
    d.onChange?.('contestants');
    return reply.code(201).send({ items: r.created });
  });

  app.patch<{ Params: { id: string } }>('/api/admin/contestants/:id', adminOnly, async (req, reply) => {
    if (!UUID.test(req.params.id)) return err(reply, 404, 'not_found', 'Участник не найден');
    const p = parseContestantPatch(req.body);
    if (!p.ok) return err(reply, 422, 'validation', p.error);
    const ev = await resolve(req, reply);
    if (!ev) return reply;
    if (ev.status === 'finished' || ev.status === 'archived') return err(reply, 409, 'event_frozen', FROZEN);
    if ((ev.windowStatus ?? 'not_open') !== 'not_open' && STRUCTURAL.some((k) => k in p.value)) return err(reply, 409, 'window_started', LOCKED);
    // Старое фото снимается с диска при замене или удалении — иначе каталог только растёт (S-13).
    let oldPhotoKey: string | null | undefined;
    if ('photoKey' in p.value && d.photoDir) oldPhotoKey = (await d.admin.listContestants(ev.id)).find((c) => c.id === req.params.id)?.photoKey;
    const r = await d.admin.updateContestant(ev.id, req.params.id, p.value, actor(req));
    if (!r.ok) return r.reason === 'not_found' ? err(reply, 404, 'not_found', 'Участник не найден') : err(reply, 422, 'code_taken', 'Такой код уже занят');
    if (oldPhotoKey && oldPhotoKey !== p.value.photoKey && d.photoDir) await unlink(join(d.photoDir, oldPhotoKey)).catch(() => {});
    d.onChange?.('contestants');
    return r.contestant;
  });

  // Право на удаление (CN-09, S-47): доступно всегда, даже у завершённого события — как отзыв согласия,
  // а не как правка состава. Бюллетени ссылаются на участника по id/code, их это не трогает.
  app.post<{ Params: { id: string } }>('/api/admin/contestants/:id/erase', adminOnly, async (req, reply) => {
    if (!UUID.test(req.params.id)) return err(reply, 404, 'not_found', 'Участник не найден');
    const ev = await resolve(req, reply);
    if (!ev) return reply;
    const r = await d.admin.eraseContestant(ev.id, req.params.id, actor(req));
    if (!r.ok) return err(reply, 404, 'not_found', 'Участник не найден');
    if (r.photoKey && d.photoDir) await unlink(join(d.photoDir, r.photoKey)).catch(() => {}); // уже мог быть удалён раньше
    d.onChange?.('contestants');
    return { ok: true };
  });

  app.post<{ Params: { id: string } }>('/api/admin/contestants/:id/consents', adminOnly, async (req, reply) => {
    if (!UUID.test(req.params.id)) return err(reply, 404, 'not_found', 'Участник не найден');
    const c = parseConsent(req.body, now());
    if (!c.ok) return err(reply, 422, 'validation', c.error);
    const ev = await resolve(req, reply); // согласия правятся всегда, в том числе у завершённого события (отзыв)
    if (!ev) return reply;
    if (!(await d.admin.addConsent(ev.id, req.params.id, c.value, actor(req)))) return err(reply, 404, 'not_found', 'Участник не найден');
    d.onChange?.('contestants');
    return reply.code(201).send({ ok: true });
  });

  app.get<{ Params: { id: string } }>('/api/admin/contestants/:id/consents', adminOnly, async (req, reply) => {
    reply.header('Cache-Control', 'no-store');
    if (!UUID.test(req.params.id)) return err(reply, 404, 'not_found', 'Участник не найден');
    const ev = await resolve(req, reply);
    if (!ev) return reply;
    const list = await d.admin.listConsents(ev.id, req.params.id);
    if (!list) return err(reply, 404, 'not_found', 'Участник не найден');
    return { items: list.map((x) => ({ ...x, ts: x.ts.toISOString(), expiresAt: x.expiresAt?.toISOString() ?? null })) };
  });
}

function present(e: EventDetail) {
  return {
    id: e.id, name: e.name, status: e.status, configVersion: e.configVersion, createdAt: e.createdAt.toISOString(), windowStatus: e.windowStatus,
    config: e.config, activeContestants: e.activeContestants, liveBallots: e.liveBallots,
  };
}
