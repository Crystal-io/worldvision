export type Role = 'director' | 'admin' | 'auditor';
export const ROLES: readonly Role[] = ['director', 'admin', 'auditor'];

export interface StaffUser {
  id: string;
  username: string;
  passwordHash: string;
  totpSecret: string;
  totpLastStep: number;
  roles: Role[];
  active: boolean;
}

/** Действующая сессия, как её видят маршруты. */
export interface StaffSession {
  userId: string;
  username: string;
  roles: Role[];
  expiresAt: Date;
}

export interface AuthStore {
  findUser(username: string): Promise<StaffUser | null>;
  /** Атомарно принять шаг TOTP: true, если он строго новее сохранённого. */
  acceptTotpStep(userId: string, step: number): Promise<boolean>;
  createSession(tokenHash: Buffer, userId: string, expiresAt: Date, ip: string | undefined): Promise<void>;
  findSession(tokenHash: Buffer, now: Date): Promise<StaffSession | null>;
  revokeSession(tokenHash: Buffer, now: Date): Promise<void>;
  audit(actor: string, action: string, payload: Record<string, unknown>): Promise<void>;
  createUser(u: { username: string; passwordHash: string; totpSecret: string; roles: Role[] }): Promise<void>;
}
