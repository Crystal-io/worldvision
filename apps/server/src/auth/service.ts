import { createHash, randomBytes } from 'node:crypto';
import { SlidingWindowLimiter } from '../rate-limit.js';
import { hashPassword, verifyPassword, verifyTotp } from './crypto.js';
import type { AuthStore, Role, StaffSession } from './types.js';

export const SESSION_COOKIE = 'wv_session';
export const SESSION_TTL_MS = 8 * 3600_000; // NFR-23: сессия ≤ 8 ч

export interface AuthOptions {
  store: AuthStore;
  /** Cookie с флагом Secure (всегда, кроме локальной разработки по http). */
  cookieSecure: boolean;
  now?: () => number;
  /** Попыток входа за 15 мин: с одного IP и на одно имя. */
  maxPerIp?: number;
  maxPerUser?: number;
}

export type LoginResult =
  | { ok: true; token: string; session: StaffSession }
  | { ok: false; status: 401 | 422 | 429; code: string; message: string; retryAfterSec?: number };

const hashToken = (t: string) => createHash('sha256').update(t).digest();

export function parseCookie(header: string | undefined, name: string): string | undefined {
  if (!header) return undefined;
  for (const part of header.split(';')) {
    const i = part.indexOf('=');
    if (i > 0 && part.slice(0, i).trim() === name) return part.slice(i + 1).trim();
  }
  return undefined;
}

export class AuthService {
  private readonly now: () => number;
  private readonly byIp: SlidingWindowLimiter;
  private readonly byUser: SlidingWindowLimiter;
  private dummy: Promise<string> | null = null;
  readonly cookieSecure: boolean;

  constructor(private readonly o: AuthOptions) {
    this.now = o.now ?? Date.now;
    this.cookieSecure = o.cookieSecure;
    this.byIp = new SlidingWindowLimiter(o.maxPerIp ?? 20, 15 * 60_000, this.now);
    this.byUser = new SlidingWindowLimiter(o.maxPerUser ?? 10, 15 * 60_000, this.now);
  }

  async login(input: { username: unknown; password: unknown; code: unknown }, ip: string | undefined): Promise<LoginResult> {
    const { username, password, code } = input;
    if (typeof username !== 'string' || typeof password !== 'string' || typeof code !== 'string'
      || username.length < 1 || username.length > 40 || password.length < 1 || password.length > 200) {
      return { ok: false, status: 422, code: 'validation', message: 'Нужны логин, пароль и код из приложения' };
    }
    const name = username.trim().toLowerCase();
    for (const [lim, key] of [[this.byIp, `ip:${ip ?? '?'}`], [this.byUser, `u:${name}`]] as const) {
      const d = lim.check(key);
      if (!d.allowed) {
        return { ok: false, status: 429, code: 'rate_limited', message: 'Слишком много попыток входа, подождите', retryAfterSec: d.retryAfterSec };
      }
    }
    const user = await this.o.store.findUser(name);
    // Хэш считаем всегда (для несуществующего имени — фиктивный), чтобы время ответа не выдавало, есть ли такой логин.
    this.dummy ??= hashPassword('dummy-password');
    const passOk = await verifyPassword(password, user?.passwordHash ?? (await this.dummy));
    const step = user ? verifyTotp(user.totpSecret, code.trim(), this.now(), user.totpLastStep) : null;
    const fail = async (): Promise<LoginResult> => {
      await this.o.store.audit(name.slice(0, 40), 'auth.login_failed', { ip: ip ?? null }).catch(() => {});
      return { ok: false, status: 401, code: 'invalid_credentials', message: 'Неверный логин, пароль или код' };
    };
    if (!user || !user.active || !passOk || step === null) return fail();
    if (!(await this.o.store.acceptTotpStep(user.id, step))) return fail(); // повтор уже использованного кода

    const token = randomBytes(32).toString('base64url');
    const expiresAt = new Date(this.now() + SESSION_TTL_MS);
    await this.o.store.createSession(hashToken(token), user.id, expiresAt, ip);
    await this.o.store.audit(user.username, 'auth.login', { ip: ip ?? null, roles: user.roles });
    return { ok: true, token, session: { userId: user.id, username: user.username, roles: user.roles, expiresAt } };
  }

  async authenticate(cookieHeader: string | undefined): Promise<StaffSession | null> {
    const t = parseCookie(cookieHeader, SESSION_COOKIE);
    if (!t || t.length > 100) return null;
    return this.o.store.findSession(hashToken(t), new Date(this.now()));
  }

  async logout(cookieHeader: string | undefined): Promise<void> {
    const t = parseCookie(cookieHeader, SESSION_COOKIE);
    if (!t || t.length > 100) return;
    const s = await this.o.store.findSession(hashToken(t), new Date(this.now()));
    await this.o.store.revokeSession(hashToken(t), new Date(this.now()));
    if (s) await this.o.store.audit(s.username, 'auth.logout', {});
  }

  cookie(token: string, maxAgeSec = SESSION_TTL_MS / 1000): string {
    return `${SESSION_COOKIE}=${token}; HttpOnly; SameSite=Strict; Path=/api; Max-Age=${maxAgeSec}${this.cookieSecure ? '; Secure' : ''}`;
  }

  hasRole(s: StaffSession, allowed: readonly Role[]): boolean {
    return s.roles.some((r) => allowed.includes(r));
  }
}
