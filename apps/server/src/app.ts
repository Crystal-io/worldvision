import Fastify, { type FastifyInstance } from 'fastify';
import { submitBallot, type SubmitDeps } from './ballots/service.js';
import { createEventService, type EventDeps } from './event/service.js';
import type { StreamHub } from './stream/hub.js';
import { registerControl } from './control/routes.js';
import { registerAuth } from './auth/routes.js';
import { registerAdmin } from './admin/routes.js';
import { registerPhotos } from './admin/photos.js';
import { registerExport } from './admin/export.js';
import { registerStatic } from './static.js';
import type { AdminStore } from './admin/types.js';
import type { AuthService } from './auth/service.js';
import type { EventStore } from './event/types.js';

export interface Deps extends SubmitDeps {
  /** Поток кадров табло (GET /api/stream); без него маршрут не регистрируется. */
  stream?: StreamHub;
  /** Публичное состояние события (GET /api/event); без него маршрут не регистрируется. */
  event?: Pick<EventDeps, 'events' | 'photoBaseUrl' | 'viewCacheMs'>;
  /** Пульт режиссёра (/api/control/*): нужен stream; нужен auth; без него маршруты не регистрируются. */
  control?: { events: EventStore; publicUrl?: string };
  /** Админка участников (/api/admin/*); нужны auth и event.events. */
  admin?: AdminStore;
  /** Каталог для загрузки фотографий участников (POST /api/admin/photos); без него загрузка не включается. */
  photoDir?: string;
  /** Вход сотрудников (/api/auth/*) и проверка ролей для пульта. */
  auth?: AuthService;
  /** За Cloudflare: брать IP клиента из CF-Connecting-IP. Включать только если сервер доступен лишь через Cloudflare. */
  trustCloudflare?: boolean;
  /** Адреса своих прокси. Без этого все зрители за прокси делят его IP и один лимит. */
  trustProxy?: string;
  /** Проверка готовности БД; в тестах подменяется. */
  checkDb: () => Promise<boolean>;
  /** Каталог со сборками фронтендов (voter, board, admin). Без него статика не отдаётся. */
  staticDir?: string;
}

const header = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);

export function buildApp(deps: Deps): FastifyInstance {
  const app = Fastify({ logger: false, bodyLimit: 8 * 1024, trustProxy: deps.trustProxy || false });

  app.get('/api/health', async () => ({ status: 'ok' }));

  app.get('/api/ready', async (_req, reply) => {
    const ok = await deps.checkDb().catch(() => false);
    return reply.code(ok ? 200 : 503).send({ ready: ok });
  });

  if (deps.event) {
    const getEvent = createEventService({ ...deps.event, deviceHashSecret: deps.deviceHashSecret });
    app.get<{ Querystring: { c?: string } }>('/api/event', async (req, reply) => {
      const deviceId = header(req.headers['x-device-id']);
      const r = await getEvent({
        c: req.query.c,
        acceptLanguage: header(req.headers['accept-language']),
        deviceId: deviceId && deviceId.length >= 8 && deviceId.length <= 128 ? deviceId : undefined,
      });
      reply.header('Cache-Control', 'no-store'); // ответ зависит от устройства (voted) и состояния окна
      if (!r) return reply.code(404).send({ code: 'no_active_event', message: 'Активного события нет' });
      return r;
    });
  }

  if (deps.stream) {
    const hub = deps.stream;
    app.get('/api/stream', async (req, reply) => {
      reply.hijack();
      const res = reply.raw;
      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-transform',
        Connection: 'keep-alive',
        'X-Accel-Buffering': 'no', // не буферизовать за nginx и подобными прокси
      });
      res.write('retry: 2000\n\n'); // клиент переподключается через 2 с и получает свежий snapshot
      let closed = false;
      let unsub: (() => void) | null = null;
      const hb = setInterval(() => res.write('event: hb\ndata: {}\n\n'), 15_000);
      req.raw.on('close', () => { closed = true; clearInterval(hb); unsub?.(); });
      const send = (m: { seq: number; type: string }) => res.write(`id: ${m.seq}\nevent: ${m.type}\ndata: ${JSON.stringify(m)}\n\n`);
      const u = await hub.subscribe(send);
      if (!u) {
        res.write('event: error\ndata: {"code":"too_many_viewers"}\n\n');
        clearInterval(hb);
        res.end();
        return reply;
      }
      if (closed) u(); else unsub = u;
      return reply;
    });
  }

  if (deps.auth) registerAuth(app, deps.auth, deps.trustCloudflare);
  if (deps.control && deps.stream && deps.auth) {
    registerControl(app, { ...deps.control, auth: deps.auth, hub: deps.stream });
    registerExport(app, { events: deps.control.events, auth: deps.auth, hub: deps.stream });
  }

  if (deps.photoDir && deps.auth) registerPhotos(app, { auth: deps.auth, dir: deps.photoDir });

  if (deps.admin && deps.auth && deps.control) registerAdmin(app, {
    auth: deps.auth, admin: deps.admin, photoDir: deps.photoDir,
    onChange: (kind) => (kind === 'status' ? deps.stream?.resetState() : deps.stream?.invalidate()),
  });

  app.post('/api/ballots', async (req, reply) => {
    const r = await submitBallot(deps, {
      body: req.body,
      deviceId: header(req.headers['x-device-id']),
      turnstileToken: header(req.headers['x-turnstile-token']),
      remoteIp: (deps.trustCloudflare ? header(req.headers['cf-connecting-ip']) : undefined) ?? req.ip,
    });
    if (!r.ok && r.retryAfterSec) reply.header('Retry-After', String(r.retryAfterSec));
    if (r.ok && r.body.status === 'accepted') deps.stream?.markDirty();
    return reply.code(r.httpStatus).send(r.body);
  });

  // Статику регистрируем последней: маршруты /api/* уже заняты и под неё не попадут.
  registerStatic(app, deps.staticDir);

  // Остальные маршруты — по docs/contracts/openapi.yaml (/api/stream, /api/control/*, /api/admin/*).
  return app;
}
