import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { AuthService } from './service.js';
import type { Role, StaffSession } from './types.js';

declare module 'fastify' {
  interface FastifyRequest { staff?: StaffSession }
}

const ip = (req: FastifyRequest, trustCloudflare: boolean) =>
  (trustCloudflare ? (req.headers['cf-connecting-ip'] as string | undefined) : undefined) ?? req.ip;

const deny = (reply: FastifyReply, status: number, code: string, message: string) => reply.code(status).send({ code, message });

/** preHandler: нужна сессия с одной из ролей. */
export function requireRole(auth: AuthService, ...roles: Role[]) {
  return async (req: FastifyRequest, reply: FastifyReply) => {
    const s = await auth.authenticate(req.headers.cookie);
    if (!s) return deny(reply, 401, 'unauthorized', 'Нужен вход');
    if (!auth.hasRole(s, roles)) return deny(reply, 403, 'forbidden', 'Недостаточно прав для этого действия');
    req.staff = s;
    return undefined;
  };
}

export function registerAuth(app: FastifyInstance, auth: AuthService, trustCloudflare = false): void {
  const dto = (s: StaffSession) => ({ username: s.username, roles: s.roles, expiresAt: s.expiresAt.toISOString() });

  app.post('/api/auth/login', async (req, reply) => {
    const b = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, unknown>;
    const r = await auth.login({ username: b.username, password: b.password, code: b.code }, ip(req, trustCloudflare));
    reply.header('Cache-Control', 'no-store');
    if (!r.ok) {
      if (r.retryAfterSec) reply.header('Retry-After', String(r.retryAfterSec));
      return deny(reply, r.status, r.code, r.message);
    }
    reply.header('Set-Cookie', auth.cookie(r.token));
    return dto(r.session);
  });

  app.post('/api/auth/logout', async (req, reply) => {
    await auth.logout(req.headers.cookie);
    reply.header('Set-Cookie', auth.cookie('', 0));
    return { ok: true };
  });

  app.get('/api/auth/me', async (req, reply) => {
    reply.header('Cache-Control', 'no-store');
    const s = await auth.authenticate(req.headers.cookie);
    if (!s) return deny(reply, 401, 'unauthorized', 'Нужен вход');
    return dto(s);
  });
}
