import type pg from 'pg';
import type { AuthStore, Role, StaffSession, StaffUser } from './types.js';

export class PgAuthStore implements AuthStore {
  constructor(private readonly pool: pg.Pool) {}

  async findUser(username: string): Promise<StaffUser | null> {
    const r = await this.pool.query(
      `select id, username, password_hash, totp_secret, totp_last_step, roles, active from staff_users where username = $1`, [username]);
    const x = r.rows[0];
    return x ? { id: x.id, username: x.username, passwordHash: x.password_hash, totpSecret: x.totp_secret,
                 totpLastStep: Number(x.totp_last_step), roles: x.roles, active: x.active } : null;
  }

  async acceptTotpStep(userId: string, step: number): Promise<boolean> {
    const r = await this.pool.query(`update staff_users set totp_last_step = $2 where id = $1 and totp_last_step < $2`, [userId, step]);
    return (r.rowCount ?? 0) === 1;
  }

  async createSession(tokenHash: Buffer, userId: string, expiresAt: Date, ip: string | undefined): Promise<void> {
    await this.pool.query(`insert into staff_sessions(token_hash, user_id, expires_at, ip) values ($1,$2,$3,$4)`, [tokenHash, userId, expiresAt, ip ?? null]);
  }

  async findSession(tokenHash: Buffer, now: Date): Promise<StaffSession | null> {
    const r = await this.pool.query(
      `select u.id, u.username, u.roles, s.expires_at
         from staff_sessions s join staff_users u on u.id = s.user_id
        where s.token_hash = $1 and s.revoked_at is null and s.expires_at > $2 and u.active`, [tokenHash, now]);
    const x = r.rows[0];
    return x ? { userId: x.id, username: x.username, roles: x.roles, expiresAt: x.expires_at } : null;
  }

  async revokeSession(tokenHash: Buffer, now: Date): Promise<void> {
    await this.pool.query(`update staff_sessions set revoked_at = $2 where token_hash = $1 and revoked_at is null`, [tokenHash, now]);
  }

  async audit(actor: string, action: string, payload: Record<string, unknown>): Promise<void> {
    await this.pool.query(`insert into audit_log(event_id, actor, action, payload) values (null,$1,$2,$3)`, [actor, action, payload]);
  }

  async createUser(u: { username: string; passwordHash: string; totpSecret: string; roles: Role[] }): Promise<void> {
    await this.pool.query(`insert into staff_users(username, password_hash, totp_secret, roles) values ($1,$2,$3,$4)`, [u.username, u.passwordHash, u.totpSecret, u.roles]);
  }
}
