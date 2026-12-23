import type { AuthStore, Role, StaffSession, StaffUser } from './types.js';

export class MemoryAuthStore implements AuthStore {
  readonly users = new Map<string, StaffUser>();
  readonly sessions = new Map<string, { s: StaffSession; revoked: boolean }>();
  readonly auditLog: { actor: string; action: string; payload: Record<string, unknown> }[] = [];
  private seq = 0;

  async findUser(username: string) { return this.users.get(username) ?? null; }
  async acceptTotpStep(userId: string, step: number) {
    const u = [...this.users.values()].find((x) => x.id === userId);
    if (!u || step <= u.totpLastStep) return false;
    u.totpLastStep = step;
    return true;
  }
  async createSession(tokenHash: Buffer, userId: string, expiresAt: Date) {
    const u = [...this.users.values()].find((x) => x.id === userId)!;
    this.sessions.set(tokenHash.toString('hex'), { s: { userId, username: u.username, roles: u.roles, expiresAt }, revoked: false });
  }
  async findSession(tokenHash: Buffer, now: Date): Promise<StaffSession | null> {
    const e = this.sessions.get(tokenHash.toString('hex'));
    if (!e || e.revoked || e.s.expiresAt <= now) return null;
    const u = this.users.get(e.s.username);
    return u?.active ? e.s : null;
  }
  async revokeSession(tokenHash: Buffer) { const e = this.sessions.get(tokenHash.toString('hex')); if (e) e.revoked = true; }
  async audit(actor: string, action: string, payload: Record<string, unknown>) { this.auditLog.push({ actor, action, payload }); }
  async createUser(u: { username: string; passwordHash: string; totpSecret: string; roles: Role[] }) {
    this.users.set(u.username, { id: `u${++this.seq}`, ...u, totpLastStep: 0, active: true });
  }
}
