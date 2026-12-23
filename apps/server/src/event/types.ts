import type { WindowStatus } from '../ballots/types.js';

export interface ContestantRow {
  code: string;
  country: string;
  name: string;
  photoKey: string | null;
  flag: string | null;
  order: number;
  /** Действующее согласие `name_country` (CN-01а). */
  nameConsent: boolean;
  /** Действующее согласие `photo` (CN-01б). */
  photoConsent: boolean;
}

export interface EventView {
  eventId: string;
  name: string;
  eventStatus: 'rehearsal' | 'live';
  roundId: string;
  windowStatus: WindowStatus;
  opensAt: Date | null;
  closesAt: Date | null;
  config: Record<string, any>;
  contestants: ContestantRow[];
}

/** code участника → (баллы → число бюллетеней). Без карантина; в репетиции — тестовые, иначе боевые. */
export type CodeCounts = Map<string, Map<number, number>>;

export interface BallotSummary {
  id: string;
  seq: number;
  createdAt: Date;
  /** Первые 8 hex-символов device_hash: чтобы заметить повторяющиеся устройства, не раскрывая хэш целиком. */
  device: string;
  picks: { code: string; points: number }[];
  quarantined: boolean;
  /** Причина последней пометки (если были). */
  reason: string | null;
}

export interface AuditRow { id: number; ts: Date; actor: string; action: string; payload: Record<string, unknown> }

export interface ChainCheck {
  ok: boolean;
  count: number;
  brokenAtSeq: number | null;
  /** Хэш последней записи цепочки (hex) — отпечаток всего журнала; null, если записей нет. */
  lastHash: string | null;
}

/** Строка выгрузки журнала голосов (S-14). Персональных данных нет: устройство — только HMAC (ARCHITECTURE §4.6, S-47). */
export interface ExportBallotRow {
  seq: number;
  id: string;
  voteId: string;
  createdAt: Date;
  channel: string;
  source: string;
  isTest: boolean;
  /** HMAC(deviceId) в hex — псевдоним устройства; у судей пусто. */
  deviceHash: string;
  picks: { rank: number; code: string; points: number }[];
  quarantined: boolean;
  quarantineReason: string | null;
  hash: string;
}

export interface QuarantineResult {
  /** Сколько бюллетеней реально сменили состояние. */
  changed: number;
  /** id, которых нет среди бюллетеней текущего раунда и режима. */
  notFound: string[];
}

export interface BallotStats { ballots: number; quarantined: number }

export interface EventStore {
  /** Последние бюллетени текущего раунда и режима (новые первыми). */
  listBallots(v: EventView, opts: { limit: number; onlyQuarantined?: boolean }): Promise<BallotSummary[]>;
  /** Карантин: новая запись в ballot_flags (+ audit_log) в одной транзакции; raw не меняется. */
  setQuarantine(v: EventView, p: { ids: string[]; quarantined: boolean; reason: string; actor: string; approvedBy?: string }): Promise<QuarantineResult>;
  listAudit(eventId: string, limit: number): Promise<AuditRow[]>;
  /** Весь журнал голосов события для выгрузки, по возрастанию seq (вместе с тестовыми: режим виден в колонке is_test). */
  exportBallots(eventId: string): Promise<ExportBallotRow[]>;
  /** Весь журнал действий события для выгрузки, по возрастанию id. */
  exportAudit(eventId: string): Promise<AuditRow[]>;
  /** Проверка хэш-цепочки журнала бюллетеней события. */
  checkChain(eventId: string): Promise<ChainCheck>;
  /** Атомарно: not_open→open или open→closed (+ запись в audit_log). false — окно было в другом состоянии. */
  transitionWindow(v: EventView, action: 'open' | 'close', actor: string): Promise<boolean>;
  /** Запись в audit_log. */
  audit(eventId: string, actor: string, action: string, payload?: Record<string, unknown>): Promise<void>;
  /** Сколько бюллетеней принято и сколько из них в карантине (в текущем режиме: боевой или репетиция). */
  getBallotStats(v: EventView): Promise<BallotStats>;
  /** Агрегат баллов для табло. */
  getPointCounts(v: EventView): Promise<CodeCounts>;
  getEventView(): Promise<EventView | null>;
  /** Голосовало ли уже это устройство в раунде (в текущем режиме: боевой или репетиция). */
  hasVoted(v: EventView, deviceHash: string): Promise<boolean>;
}
