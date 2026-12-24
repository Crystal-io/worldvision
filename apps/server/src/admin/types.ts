export const PURPOSES = ['name_country', 'photo', 'media', 'archive'] as const;
export type Purpose = (typeof PURPOSES)[number];

export interface AdminContestant {
  id: string;
  code: string;
  country: string;
  name: string;
  /** ISO 8601 (YYYY-MM-DD) или null. Только для админки: наружу не отдаётся. */
  birthDate: string | null;
  order: number;
  photoKey: string | null;
  flag: string | null;
  active: boolean;
  /** Действующие согласия по целям (последняя запись журнала, срок учтён). */
  consents: Record<Purpose, boolean>;
}

export interface ContestantInput {
  code: string;
  country: string;
  name: string;
  birthDate: string | null;
  order: number;
  photoKey: string | null;
  flag: string | null;
  active: boolean;
}

export type ContestantPatch = Partial<ContestantInput>;

export interface ConsentInput {
  purpose: Purpose;
  granted: boolean;
  textVersion: string;
  method: string;
  proofRef: string | null;
  expiresAt: Date | null;
}

export interface ConsentEntry {
  id: number;
  purpose: Purpose;
  granted: boolean;
  textVersion: string;
  method: string;
  proofRef: string | null;
  actor: string;
  ts: Date;
  expiresAt: Date | null;
}

export type CreateResult = { ok: true; created: AdminContestant[] } | { ok: false; taken: string[] };
export type UpdateResult = { ok: true; contestant: AdminContestant } | { ok: false; reason: 'not_found' | 'code_taken' };
/** Удаление персональных данных по запросу (CN-09, S-47): имя и фото — с кодом бюллетени не теряют ссылку. */
export type EraseResult = { ok: true; photoKey: string | null } | { ok: false; reason: 'not_found' };

export type EventStatus = 'draft' | 'configured' | 'rehearsal' | 'live' | 'finished' | 'archived';
export type WindowState = 'not_open' | 'open' | 'closed';

export interface EventSummary {
  id: string;
  name: string;
  status: EventStatus;
  configVersion: number;
  createdAt: Date;
  windowStatus: WindowState | null;
}

export interface EventDetail extends EventSummary {
  config: Record<string, any>;
  roundId: string | null;
  activeContestants: number;
  /** Боевые (не тестовые) бюллетени. */
  liveBallots: number;
  /** Другое событие уже в репетиции или идёт. */
  otherActive: boolean;
}

export interface ConfigVersion { version: number; config: Record<string, any>; actor: string; ts: Date }

/** Проверка под блокировкой строки события: вернуть текст отказа или null. */
export type SaveGuard = (current: { status: EventStatus; windowStatus: WindowState | null; config: Record<string, any> }) => { code: string; message: string } | null;

export type SaveResult =
  | { ok: true; version: number; status: EventStatus }
  | { ok: false; reason: 'not_found' | 'version_conflict' | 'guard'; code?: string; message?: string; currentVersion?: number };

export interface AdminStore {
  /** Событие, с которым по умолчанию работает админка: последнее из draft/configured/rehearsal/live. */
  workingEventId(): Promise<string | null>;
  listEvents(): Promise<EventSummary[]>;
  getEvent(id: string): Promise<EventDetail | null>;
  createEvent(name: string, config: Record<string, any>, actor: string): Promise<EventDetail>;
  renameEvent(id: string, name: string, actor: string): Promise<boolean>;
  /** Новая версия конфигурации; draft → configured. baseVersion — версия, которую правили (защита от затирания чужих правок). */
  saveConfig(id: string, config: Record<string, any>, baseVersion: number, actor: string, guard: SaveGuard): Promise<SaveResult>;
  listVersions(id: string): Promise<ConfigVersion[] | null>;
  /** Атомарно from→to (false, если статус уже другой). newRound — завести новый раунд окна (репетиционный закрывается навсегда). */
  setStatus(id: string, from: EventStatus, to: EventStatus, actor: string, newRound: boolean): Promise<boolean>;
  listContestants(eventId: string): Promise<AdminContestant[]>;
  createContestants(eventId: string, items: ContestantInput[], actor: string): Promise<CreateResult>;
  updateContestant(eventId: string, id: string, patch: ContestantPatch, actor: string): Promise<UpdateResult>;
  /**
   * Право на удаление (CN-09): имя заменяется на код, дата рождения и фото стираются.
   * Код, страна, порядок и бюллетени не трогаем — на участника ссылается append-only журнал голосов.
   * Доступно всегда, в том числе у завершённого/архивного события (как и отзыв согласия).
   */
  eraseContestant(eventId: string, id: string, actor: string): Promise<EraseResult>;
  addConsent(eventId: string, id: string, c: ConsentInput, actor: string): Promise<boolean>;
  listConsents(eventId: string, id: string): Promise<ConsentEntry[] | null>;
}
