export type Scene = 'idle' | 'intro' | 'board' | 'fight' | 'finale' | 'winner' | 'emergency' | 'blackout' | 'qr';
export type Overlay = 'freeze' | 'blackout' | 'emergency';

export interface ControlState {
  eventId: string;
  name: string;
  eventStatus: 'rehearsal' | 'live';
  window: { status: 'not_open' | 'open' | 'closed'; opensAt: string | null; closesAt: string | null; graceSec: number };
  scene: Scene;
  overlay: Overlay | null;
  phase: 'live' | 'finale';
  mode: 'real' | 'equalize';
  finale: { startedAt: string; durationSec: number; t: number | null } | null;
  ballots: number;
  quarantined: number;
  quarantineRequiresApprover: boolean;
  voteUrl: string;
  /** Та же подпись, что под QR на экране: для печатных карточек. */
  qrCaption: string | null;
  qr: { code: string | null; closeAt: string | null };
  boardsConnected: number;
  raw: { code: string; points: number }[];
  display: { code: string; points: number; rank: number }[];
}

export type ApiResult<T> = { ok: true; data: T } | { ok: false; status: number; code: string; message: string; errors?: { path: string; message: string }[] };

export interface BallotItem {
  id: string; seq: number; createdAt: string; device: string;
  picks: { code: string; points: number }[]; quarantined: boolean; reason: string | null;
}
export interface AuditItem { id: number; ts: string; actor: string; action: string; payload: Record<string, unknown> }
export interface ChainCheck { ok: boolean; count: number; brokenAtSeq: number | null; lastHash: string | null }

export type Role = 'director' | 'admin' | 'auditor';
export interface Me { username: string; roles: Role[]; expiresAt: string }

export type Purpose = 'name_country' | 'photo' | 'media' | 'archive';
export interface AdminContestant {
  id: string; code: string; country: string; name: string; order: number;
  /** ГГГГ-ММ-ДД или null. Только в админке: наружу сервер дату не отдаёт. */
  birthDate: string | null;
  photoKey: string | null; flag: string | null; active: boolean; consents: Record<Purpose, boolean>;
}
export interface NewContestant { code: string; country: string; name: string; order: number; birthDate?: string | null; photoKey?: string | null; flag?: string | null }
/** Ответ POST /api/admin/photos: ключ для photoKey и адрес, по которому фото уже доступно. */
export interface UploadedPhoto { photoKey: string; url: string; bytes: number }
export interface ConsentLogItem {
  id: number; purpose: Purpose; granted: boolean; textVersion: string; method: string; proofRef: string | null;
  actor: string; ts: string; expiresAt: string | null;
}

export type EventStatus = 'draft' | 'configured' | 'rehearsal' | 'live' | 'finished' | 'archived';
export interface EventSummary { id: string; name: string; status: EventStatus; configVersion: number; createdAt: string; windowStatus: 'not_open' | 'open' | 'closed' | null }
export interface EventDetail extends EventSummary { config: Record<string, any>; activeContestants: number; liveBallots: number }
export interface ConfigVersion { version: number; config: Record<string, any>; actor: string; ts: string }
