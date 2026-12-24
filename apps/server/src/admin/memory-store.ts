import type { MemoryEventStore } from '../event/memory-store.js';
import type {
  AdminContestant, AdminStore, ConfigVersion, ConsentEntry, ConsentInput, ContestantInput, ContestantPatch, CreateResult,
  EventDetail, EventStatus, EventSummary, SaveGuard, SaveResult, UpdateResult, WindowState,
} from './types.js';

interface Ev { id: string; name: string; status: EventStatus; config: Record<string, any>; configVersion: number; createdAt: Date; window: WindowState; liveBallots: number; versions: ConfigVersion[] }

export class MemoryAdminStore implements AdminStore {
  readonly rows: AdminContestant[] = [];
  readonly consents = new Map<string, ConsentEntry[]>();
  readonly auditLog: { actor: string; action: string; payload?: unknown }[] = [];
  readonly events: Ev[] = [];
  newRounds = 0;
  private seq = 0;
  now = () => new Date();

  /** viewSource — события тестов старого вида: единственное «активное» событие берётся из MemoryEventStore. */
  constructor(private readonly viewSource?: MemoryEventStore) {}

  private fromView(): Ev | null {
    const v = this.viewSource?.view;
    if (!v) return null;
    return { id: v.eventId, name: v.name, status: v.eventStatus, config: v.config, configVersion: 1, createdAt: new Date(0), window: v.windowStatus, liveBallots: 0, versions: [] };
  }
  private find(id: string): Ev | null { return this.events.find((e) => e.id === id) ?? (this.fromView()?.id === id ? this.fromView() : null); }
  private detail(e: Ev): EventDetail {
    const others = [...this.events].some((o) => o.id !== e.id && (o.status === 'rehearsal' || o.status === 'live'));
    return { id: e.id, name: e.name, status: e.status, configVersion: e.configVersion, createdAt: e.createdAt, windowStatus: e.window, config: e.config,
      roundId: 'r-' + e.id, activeContestants: this.rows.filter((r) => r.active).length, liveBallots: e.liveBallots, otherActive: others };
  }

  async workingEventId() {
    const live = [...this.events].reverse().find((e) => e.status !== 'finished' && e.status !== 'archived');
    return live?.id ?? this.fromView()?.id ?? null;
  }
  async listEvents(): Promise<EventSummary[]> {
    const all = [...this.events, ...(this.events.length ? [] : [this.fromView()].filter((x): x is Ev => !!x))];
    return all.reverse().map(({ id, name, status, configVersion, createdAt, window }) => ({ id, name, status, configVersion, createdAt, windowStatus: window }));
  }
  async getEvent(id: string) { const e = this.find(id); return e ? this.detail(e) : null; }
  async createEvent(name: string, config: Record<string, any>, actor: string) {
    const e: Ev = { id: `11111111-1111-4111-8111-${String(++this.seq).padStart(12, '0')}`, name, status: 'draft', config, configVersion: 1, createdAt: this.now(), window: 'not_open', liveBallots: 0,
      versions: [{ version: 1, config, actor, ts: this.now() }] };
    this.events.push(e);
    this.auditLog.push({ actor, action: 'event.create' });
    return this.detail(e);
  }
  async renameEvent(id: string, name: string, actor: string) {
    const e = this.find(id); if (!e) return false;
    e.name = name; this.auditLog.push({ actor, action: 'event.rename' }); return true;
  }
  async saveConfig(id: string, config: Record<string, any>, baseVersion: number, actor: string, guard: SaveGuard): Promise<SaveResult> {
    const e = this.find(id);
    if (!e) return { ok: false, reason: 'not_found' };
    if (e.configVersion !== baseVersion) return { ok: false, reason: 'version_conflict', currentVersion: e.configVersion };
    const g = guard({ status: e.status, windowStatus: e.window, config: e.config });
    if (g) return { ok: false, reason: 'guard', ...g };
    e.config = config; e.configVersion += 1;
    if (e.status === 'draft') e.status = 'configured';
    e.versions.push({ version: e.configVersion, config, actor, ts: this.now() });
    this.auditLog.push({ actor, action: 'config.save', payload: { version: e.configVersion } });
    return { ok: true, version: e.configVersion, status: e.status };
  }
  async listVersions(id: string) { const e = this.find(id); return e ? [...e.versions].reverse() : null; }
  async setStatus(id: string, from: EventStatus, to: EventStatus, actor: string, newRound: boolean) {
    const e = this.find(id);
    if (!e || e.status !== from) return false;
    e.status = to;
    if (newRound) { e.window = 'not_open'; this.newRounds++; }
    this.auditLog.push({ actor, action: 'event.status', payload: { from, to } });
    return true;
  }

  async listContestants() { return [...this.rows].sort((a, b) => a.order - b.order); }

  async createContestants(_e: string, items: ContestantInput[], actor: string): Promise<CreateResult> {
    const taken = items.filter((i) => this.rows.some((r) => r.code === i.code)).map((i) => i.code);
    if (taken.length) return { ok: false, taken };
    const created = items.map((i): AdminContestant => ({
      id: `00000000-0000-4000-8000-${String(++this.seq).padStart(12, '0')}`, ...i,
      consents: { name_country: false, photo: false, media: false, archive: false },
    }));
    this.rows.push(...created);
    this.auditLog.push({ actor, action: 'contestant.create' });
    return { ok: true, created };
  }

  async updateContestant(_e: string, id: string, patch: ContestantPatch, actor: string): Promise<UpdateResult> {
    const r = this.rows.find((x) => x.id === id);
    if (!r) return { ok: false, reason: 'not_found' };
    if (patch.code && patch.code !== r.code && this.rows.some((x) => x.code === patch.code)) return { ok: false, reason: 'code_taken' };
    Object.assign(r, patch);
    this.auditLog.push({ actor, action: 'contestant.update' });
    return { ok: true, contestant: r };
  }

  async eraseContestant(_e: string, id: string, actor: string) {
    const r = this.rows.find((x) => x.id === id);
    if (!r) return { ok: false as const, reason: 'not_found' as const };
    const photoKey = r.photoKey;
    r.name = r.code; // не пустая строка (валидация), но уже не персональные данные
    r.birthDate = null;
    r.photoKey = null;
    this.auditLog.push({ actor, action: 'contestant.erase', payload: { id } });
    return { ok: true as const, photoKey };
  }

  async addConsent(_e: string, id: string, c: ConsentInput, actor: string) {
    const r = this.rows.find((x) => x.id === id);
    if (!r) return false;
    const list = this.consents.get(id) ?? [];
    const ts = this.now();
    list.push({ id: list.length + 1, ...c, actor, ts });
    this.consents.set(id, list);
    r.consents[c.purpose] = c.granted && (!c.expiresAt || c.expiresAt > ts);
    this.auditLog.push({ actor, action: c.granted ? 'consent.grant' : 'consent.revoke' });
    return true;
  }

  async listConsents(_e: string, id: string) {
    if (!this.rows.some((x) => x.id === id)) return null;
    return [...(this.consents.get(id) ?? [])].reverse();
  }
}
