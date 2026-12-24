import type { FastifyInstance, FastifyReply } from 'fastify';
import { requireRole } from '../auth/routes.js';
import type { AuthService } from '../auth/service.js';
import type { EventStore } from '../event/types.js';
import type { StreamHub } from '../stream/hub.js';
import { qrCaption, voteUrl, type Scene } from '../stream/frame.js';

export interface ControlDeps {
  auth: AuthService;
  events: EventStore;
  hub: StreamHub;
  /** Публичный адрес приложения зрителя (зашит в QR). */
  publicUrl?: string;
  now?: () => number;
}

const SCENES: Scene[] = ['idle', 'intro', 'board', 'fight', 'finale', 'winner', 'emergency', 'blackout', 'qr'];
const OVERLAYS = ['freeze', 'blackout', 'emergency'] as const;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DEFAULT_FINALE_SEC = 20;

const err = (reply: FastifyReply, status: number, code: string, message: string) => reply.code(status).send({ code, message });

const obj = (b: unknown): Record<string, unknown> => (b && typeof b === 'object' ? (b as Record<string, unknown>) : {});

export function registerControl(app: FastifyInstance, d: ControlDeps): void {
  // Права по действиям (Q-14): режиссёр ведёт шоу, администратор разбирает голоса, аудитор только читает.
  const director = { preHandler: requireRole(d.auth, 'director') };
  const readState = { preHandler: requireRole(d.auth, 'director', 'admin', 'auditor') };
  const adminOnly = { preHandler: requireRole(d.auth, 'admin') };
  const readBallots = { preHandler: requireRole(d.auth, 'admin', 'auditor') };
  const readAudit = readBallots;

  const windowDto = (v: { windowStatus: string; opensAt: Date | null; closesAt: Date | null; config: Record<string, any> }) => ({
    status: v.windowStatus,
    opensAt: v.opensAt?.toISOString() ?? null,
    closesAt: v.closesAt?.toISOString() ?? null,
    graceSec: v.config.voting?.graceSec ?? 5,
  });

  app.get('/api/control/state', readState, async (_req, reply) => {
    reply.header('Cache-Control', 'no-store');
    const i = await d.hub.inspect();
    if (!i) return err(reply, 404, 'no_active_event', 'Активного события нет');
    const stats = await d.events.getBallotStats(i.view);
    const st = d.hub.state;
    return {
      eventId: i.view.eventId,
      name: i.view.name,
      eventStatus: i.view.eventStatus,
      window: windowDto(i.view),
      scene: st.scene,
      overlay: st.overlay,
      phase: i.body.phase,
      mode: i.body.mode,
      finale: st.finale ? { startedAt: new Date(st.finale.startedAtMs).toISOString(), durationSec: st.finale.durationMs / 1000, t: i.body.finaleT } : null,
      ballots: stats.ballots,
      quarantined: stats.quarantined,
      voteUrl: voteUrl(d.publicUrl ?? 'http://localhost:5173', null),
      qrCaption: qrCaption(i.view.config ?? {}),
      qr: { code: d.hub.state.qrCode ?? null, closeAt: d.hub.state.closeAtMs && i.view.windowStatus === 'open' ? new Date(d.hub.state.closeAtMs).toISOString() : null },
      quarantineRequiresApprover: i.view.config.quarantine?.requireApprover === true,
      boardsConnected: d.hub.subscribers,
      raw: i.view.contestants.map((c) => ({ code: c.code, points: i.raw[c.code] ?? 0 })),
      display: i.rows.map((r) => ({ code: r.code, points: r.score, rank: r.rank })),
    };
  });

  app.post<{ Params: { action: string } }>('/api/control/window/:action', director, async (req, reply) => {
    const action = req.params.action;
    if (action !== 'open' && action !== 'close') return err(reply, 404, 'not_found', 'Неизвестное действие');
    if (obj(req.body).confirmed !== true) return err(reply, 422, 'confirm_required', 'Нужно подтверждение');
    const view = (await d.hub.inspect())?.view;
    if (!view) return err(reply, 404, 'no_active_event', 'Активного события нет');
    const ok = await d.events.transitionWindow(view, action, req.staff!.username);
    if (!ok) {
      return err(reply, 409, 'invalid_transition', action === 'open'
        ? 'Открыть можно только окно, которое ещё не открывалось (закрытое не переоткрывается, D-28)'
        : 'Закрыть можно только открытое окно');
    }
    if (action === 'close') d.hub.setCloseAt(null); // таймер на экране QR больше не нужен
    d.hub.markDirty();
    const fresh = (await d.hub.inspect())!.view;
    return windowDto(fresh);
  });

  /** Обратный отсчёт на экране QR: только показ, окно само не закрывается — закрывает режиссёр. */
  app.post('/api/control/window/timer', director, async (req, reply) => {
    const s = obj(req.body).seconds;
    if (s !== null && (!Number.isInteger(s) || (s as number) < 10 || (s as number) > 7200)) return err(reply, 422, 'validation', 'seconds: целое от 10 до 7200 или null');
    const view = (await d.hub.inspect())?.view;
    if (!view) return err(reply, 404, 'no_active_event', 'Активного события нет');
    if (s !== null && view.windowStatus !== 'open') return err(reply, 409, 'window_not_open', 'Таймер ставится только при открытом окне');
    d.hub.setCloseAt(s === null ? null : (d.now ?? Date.now)() + (s as number) * 1000);
    await d.events.audit(view.eventId, req.staff!.username, 'window.timer', { seconds: s });
    return { closeAt: d.hub.state.closeAtMs ? new Date(d.hub.state.closeAtMs).toISOString() : null };
  });

  /** Предвыбор участника в QR на экране (?c=); null — общий QR, как на карточках. */
  app.post('/api/control/qr', director, async (req, reply) => {
    const code = obj(req.body).code;
    const view = (await d.hub.inspect())?.view;
    if (!view) return err(reply, 404, 'no_active_event', 'Активного события нет');
    if (code !== null && (typeof code !== 'string' || !view.contestants.some((c) => c.code === code))) return err(reply, 422, 'validation', 'code: код активного участника или null');
    d.hub.setQrCode(code as string | null);
    await d.events.audit(view.eventId, req.staff!.username, 'qr.set', { code });
    return { code, url: voteUrl(d.publicUrl ?? 'http://localhost:5173', code as string | null) };
  });

  app.post('/api/control/scene', director, async (req, reply) => {
    const scene = obj(req.body).scene;
    if (typeof scene !== 'string' || !SCENES.includes(scene as Scene)) return err(reply, 422, 'validation', 'Неизвестная сцена');
    if (scene === 'finale') return err(reply, 409, 'use_finale_start', 'Финал запускается через /control/finale/start');
    d.hub.setScene(scene as Scene);
    const view = (await d.hub.inspect())?.view;
    if (view) await d.events.audit(view.eventId, req.staff!.username, 'scene.set', { scene });
    return { scene };
  });

  app.post('/api/control/overlay', director, async (req, reply) => {
    const b = obj(req.body);
    if (typeof b.overlay !== 'string' || !(OVERLAYS as readonly string[]).includes(b.overlay) || typeof b.on !== 'boolean') {
      return err(reply, 422, 'validation', 'Нужны overlay (freeze|blackout|emergency) и on (boolean)');
    }
    const overlay = b.overlay as (typeof OVERLAYS)[number];
    if (b.on) d.hub.setOverlay(overlay);
    else if (d.hub.state.overlay === overlay) d.hub.setOverlay(null);
    const view = (await d.hub.inspect())?.view;
    if (view) await d.events.audit(view.eventId, req.staff!.username, 'overlay.set', { overlay, on: b.on });
    return { overlay: d.hub.state.overlay };
  });

  app.post('/api/control/finale/start', director, async (req, reply) => {
    const b = obj(req.body);
    if (b.confirmed !== true || b.confirmedTwice !== true) return err(reply, 422, 'confirm_required', 'Финал требует двойного подтверждения');
    let target: number | undefined;
    if (b.targetOverride !== undefined) {
      if (!Number.isInteger(b.targetOverride) || (b.targetOverride as number) < 0) return err(reply, 422, 'validation', 'targetOverride: целое ≥ 0');
      target = b.targetOverride as number;
    }
    const view = (await d.hub.inspect())?.view;
    if (!view) return err(reply, 404, 'no_active_event', 'Активного события нет');
    if (view.config.features?.equalize !== true) return err(reply, 409, 'mode_real', 'Режим «Все вместе» выключен: финал только в нём');
    if (view.windowStatus !== 'closed') return err(reply, 409, 'window_not_closed', 'Финал запускается после закрытия окна голосования');
    if (d.hub.state.finale) return err(reply, 409, 'finale_running', 'Финал уже запущен');
    const sec = Number(view.config.equalize?.finaleDurationSec) > 0 ? Number(view.config.equalize.finaleDurationSec) : DEFAULT_FINALE_SEC;
    await d.hub.startFinale(sec, target);
    await d.events.audit(view.eventId, req.staff!.username, 'finale.start', { durationSec: sec, ...(target !== undefined ? { targetOverride: target } : {}) });
    return { started: true, durationSec: sec };
  });

  app.get<{ Querystring: { limit?: string; quarantined?: string } }>('/api/control/ballots', readBallots, async (req, reply) => {
    reply.header('Cache-Control', 'no-store');
    const view = (await d.hub.inspect())?.view;
    if (!view) return err(reply, 404, 'no_active_event', 'Активного события нет');
    const limit = Math.min(200, Math.max(1, Number(req.query.limit) || 50));
    const items = await d.events.listBallots(view, { limit, onlyQuarantined: req.query.quarantined === '1' });
    return { items: items.map((b) => ({ ...b, createdAt: b.createdAt.toISOString() })) };
  });

  app.post('/api/control/quarantine', adminOnly, async (req, reply) => {
    const b = obj(req.body);
    const ids = b.ballotIds;
    if (!Array.isArray(ids) || ids.length < 1 || ids.length > 200 || !ids.every((x) => typeof x === 'string' && UUID.test(x))) {
      return err(reply, 422, 'validation', 'ballotIds: от 1 до 200 идентификаторов бюллетеней');
    }
    if (typeof b.quarantined !== 'boolean') return err(reply, 422, 'validation', 'quarantined: true или false');
    const reason = typeof b.reason === 'string' ? b.reason.trim() : '';
    if (reason.length < 3 || reason.length > 500) return err(reply, 422, 'validation', 'reason: от 3 до 500 символов');
    const view = (await d.hub.inspect())?.view;
    if (!view) return err(reply, 404, 'no_active_event', 'Активного события нет');
    const approvedBy = typeof b.approvedBy === 'string' ? b.approvedBy.trim() : '';
    if (view.config.quarantine?.requireApprover === true && (approvedBy.length < 2 || approvedBy.length > 80)) {
      return err(reply, 422, 'approver_required', 'Нужен второй подтверждающий (approvedBy)');
    }
    const r = await d.events.setQuarantine(view, {
      ids: [...new Set(ids as string[])], quarantined: b.quarantined, reason, actor: req.staff!.username, ...(approvedBy ? { approvedBy } : {}),
    });
    if (r.notFound.length) return err(reply, 404, 'ballot_not_found', `Бюллетени не найдены в текущем раунде: ${r.notFound.length}`);
    d.hub.markDirty(); // табло пересчитает счёт на ближайшем тике
    return { changed: r.changed, requested: new Set(ids as string[]).size };
  });

  app.get<{ Querystring: { limit?: string } }>('/api/control/audit', readAudit, async (req, reply) => {
    reply.header('Cache-Control', 'no-store');
    const view = (await d.hub.inspect())?.view;
    if (!view) return err(reply, 404, 'no_active_event', 'Активного события нет');
    const rows = await d.events.listAudit(view.eventId, Math.min(500, Math.max(1, Number(req.query.limit) || 100)));
    return { items: rows.map((a) => ({ ...a, ts: a.ts.toISOString() })) };
  });

  app.get('/api/control/chain-check', readAudit, async (req, reply) => {
    reply.header('Cache-Control', 'no-store');
    const view = (await d.hub.inspect())?.view;
    if (!view) return err(reply, 404, 'no_active_event', 'Активного события нет');
    const c = await d.events.checkChain(view.eventId);
    await d.events.audit(view.eventId, req.staff!.username, 'chain.check', { ok: c.ok, count: c.count, brokenAtSeq: c.brokenAtSeq });
    return c;
  });

  /** Сброс финала — только в репетиции (в бою откатить показ нельзя). */
  app.post('/api/control/finale/reset', director, async (req, reply) => {
    if (obj(req.body).confirmed !== true) return err(reply, 422, 'confirm_required', 'Нужно подтверждение');
    const view = (await d.hub.inspect())?.view;
    if (!view) return err(reply, 404, 'no_active_event', 'Активного события нет');
    if (view.eventStatus !== 'rehearsal') return err(reply, 409, 'not_rehearsal', 'Сбросить финал можно только в репетиции');
    d.hub.resetFinale();
    d.hub.setScene('board');
    await d.events.audit(view.eventId, req.staff!.username, 'finale.reset');
    return { reset: true };
  });
}
