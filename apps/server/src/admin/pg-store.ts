import type pg from 'pg';
import type {
  AdminContestant, AdminStore, ConfigVersion, ConsentEntry, ConsentInput, ContestantInput, ContestantPatch, CreateResult, EraseResult, EventDetail, EventStatus,
  EventSummary, Purpose, SaveGuard, SaveResult, UpdateResult,
} from './types.js';

const COLS = `c.id, c.code, c.country, c.name, to_char(c.birth_date, 'YYYY-MM-DD') as birth_date, c.sort_order, c.photo_key, c.flag, c.active,
  coalesce((select jsonb_object_agg(cc.purpose, cc.active) from contestant_consent cc where cc.contestant_id = c.id), '{}'::jsonb) as consents`;

function map(x: any): AdminContestant {
  const has = (p: Purpose) => x.consents?.[p] === true;
  return {
    id: x.id, code: x.code, country: x.country, name: x.name, birthDate: x.birth_date ?? null, order: x.sort_order,
    photoKey: x.photo_key, flag: x.flag, active: x.active,
    consents: { name_country: has('name_country'), photo: has('photo'), media: has('media'), archive: has('archive') },
  };
}


const EVENT_SQL = `
  select e.id, e.name, e.status, e.config, e.config_version, e.created_at, r.id as round_id, r.status as wstatus,
         (select count(*)::int from contestants c where c.event_id = e.id and c.active) as active_contestants,
         (select count(*)::int from ballots b where b.event_id = e.id and not b.is_test) as live_ballots,
         exists (select 1 from events o where o.id <> e.id and o.status in ('rehearsal','live')) as other_active
    from events e left join rounds r on r.event_id = e.id and r.kind = 'general'`;

function mapSummary(x: any): EventSummary {
  return { id: x.id, name: x.name, status: x.status, configVersion: x.config_version, createdAt: x.created_at, windowStatus: x.wstatus ?? null };
}
function mapDetail(x: any): EventDetail {
  return { ...mapSummary(x), config: x.config ?? {}, roundId: x.round_id ?? null, activeContestants: x.active_contestants, liveBallots: x.live_ballots, otherActive: x.other_active };
}

/**
 * audit_log неизменяем (триггер), стереть из него потом нечего: значения персональных полей туда
 * не пишем вовсе, только их названия (CN-09).
 */
function auditChanges(patch: ContestantPatch) {
  const { name, birthDate, photoKey, ...changes } = patch;
  const personal = Object.entries({ name, birthDate, photoKey }).filter(([, v]) => v !== undefined).map(([k]) => k);
  return { changes, ...(personal.length ? { personal } : {}) };
}

export class PgAdminStore implements AdminStore {
  constructor(private readonly pool: pg.Pool) {}

  async workingEventId(): Promise<string | null> {
    const r = await this.pool.query(`select id from events where status in ('draft','configured','rehearsal','live') order by created_at desc limit 1`);
    return r.rows[0]?.id ?? null;
  }

  async listEvents(): Promise<EventSummary[]> {
    const r = await this.pool.query(`select e.id, e.name, e.status, e.config_version, e.created_at, r.status as wstatus
      from events e left join rounds r on r.event_id = e.id and r.kind = 'general' order by e.created_at desc`);
    return r.rows.map(mapSummary);
  }

  async getEvent(id: string): Promise<EventDetail | null> {
    const r = await this.pool.query(`${EVENT_SQL} where e.id = $1`, [id]);
    return r.rows[0] ? mapDetail(r.rows[0]) : null;
  }

  async createEvent(name: string, config: Record<string, any>, actor: string): Promise<EventDetail> {
    const client = await this.pool.connect();
    try {
      await client.query('begin');
      const e = await client.query(`insert into events(name, status, config, config_version) values ($1,'draft',$2,1) returning id`, [name, config]);
      const id = e.rows[0].id as string;
      await client.query(`insert into event_config_versions(event_id, version, config, actor) values ($1,1,$2,$3)`, [id, config, actor]);
      await client.query(`insert into rounds(event_id, status) values ($1,'not_open')`, [id]);
      await client.query(`insert into audit_log(event_id, actor, action, payload) values ($1,$2,'event.create',$3)`, [id, actor, { name }]);
      await client.query('commit');
      return (await this.getEvent(id))!;
    } catch (e) {
      await client.query('rollback').catch(() => {});
      throw e;
    } finally {
      client.release();
    }
  }

  async renameEvent(id: string, name: string, actor: string): Promise<boolean> {
    const r = await this.pool.query(`update events set name = $2 where id = $1`, [id, name]);
    if (!r.rowCount) return false;
    await this.pool.query(`insert into audit_log(event_id, actor, action, payload) values ($1,$2,'event.rename',$3)`, [id, actor, { name }]);
    return true;
  }

  async saveConfig(id: string, config: Record<string, any>, baseVersion: number, actor: string, guard: SaveGuard): Promise<SaveResult> {
    const client = await this.pool.connect();
    try {
      await client.query('begin');
      const cur = await client.query(
        `select e.status, e.config, e.config_version, r.status as wstatus
           from events e left join rounds r on r.event_id = e.id and r.kind = 'general' where e.id = $1 for update of e`, [id]);
      const x = cur.rows[0];
      if (!x) { await client.query('rollback'); return { ok: false, reason: 'not_found' }; }
      if (x.config_version !== baseVersion) { await client.query('rollback'); return { ok: false, reason: 'version_conflict', currentVersion: x.config_version }; }
      const g = guard({ status: x.status, windowStatus: x.wstatus ?? null, config: x.config ?? {} });
      if (g) { await client.query('rollback'); return { ok: false, reason: 'guard', ...g }; }
      const version = x.config_version + 1;
      const status: EventStatus = x.status === 'draft' ? 'configured' : x.status;
      await client.query(`update events set config = $2, config_version = $3, status = $4 where id = $1`, [id, config, version, status]);
      await client.query(`insert into event_config_versions(event_id, version, config, actor) values ($1,$2,$3,$4)`, [id, version, config, actor]);
      await client.query(`insert into audit_log(event_id, actor, action, payload) values ($1,$2,'config.save',$3)`, [id, actor, { version }]);
      await client.query('commit');
      return { ok: true, version, status };
    } catch (e) {
      await client.query('rollback').catch(() => {});
      throw e;
    } finally {
      client.release();
    }
  }

  async listVersions(id: string): Promise<ConfigVersion[] | null> {
    const own = await this.pool.query(`select 1 from events where id = $1`, [id]);
    if (!own.rowCount) return null;
    const r = await this.pool.query(`select version, config, actor, ts from event_config_versions where event_id = $1 order by version desc`, [id]);
    return r.rows.map((x) => ({ version: x.version, config: x.config, actor: x.actor, ts: x.ts }));
  }

  async setStatus(id: string, from: EventStatus, to: EventStatus, actor: string, newRound: boolean): Promise<boolean> {
    const client = await this.pool.connect();
    try {
      await client.query('begin');
      const r = await client.query(`update events set status = $3 where id = $1 and status = $2`, [id, from, to]);
      if (!r.rowCount) { await client.query('rollback'); return false; }
      if (newRound) {
        // репетиционный раунд остаётся в журнале, но перестаёт быть боевым; для боя — чистое окно
        await client.query(`update rounds set kind = 'rehearsal' where event_id = $1 and kind = 'general'`, [id]);
        await client.query(`insert into rounds(event_id, status) values ($1,'not_open')`, [id]);
      }
      await client.query(`insert into audit_log(event_id, actor, action, payload) values ($1,$2,'event.status',$3)`, [id, actor, { from, to, newRound }]);
      await client.query('commit');
      return true;
    } catch (e) {
      await client.query('rollback').catch(() => {});
      throw e;
    } finally {
      client.release();
    }
  }


  async listContestants(eventId: string): Promise<AdminContestant[]> {
    const r = await this.pool.query(`select ${COLS} from contestants c where c.event_id = $1 order by c.sort_order, c.code`, [eventId]);
    return r.rows.map(map);
  }

  async createContestants(eventId: string, items: ContestantInput[], actor: string): Promise<CreateResult> {
    const client = await this.pool.connect();
    try {
      await client.query('begin');
      const exist = await client.query(`select code from contestants where event_id = $1 and code = any($2::text[])`, [eventId, items.map((i) => i.code)]);
      if (exist.rowCount) { await client.query('rollback'); return { ok: false, taken: exist.rows.map((x) => x.code) }; }
      const ids: string[] = [];
      for (const i of items) {
        const r = await client.query(
          `insert into contestants(event_id, code, country, name, birth_date, sort_order, photo_key, flag, active)
             values ($1,$2,$3,$4,$5::date,$6,$7,$8,$9) returning id`,
          [eventId, i.code, i.country, i.name, i.birthDate, i.order, i.photoKey, i.flag, i.active]);
        ids.push(r.rows[0].id);
      }
      await client.query(`insert into audit_log(event_id, actor, action, payload) values ($1,$2,'contestant.create',$3)`,
        [eventId, actor, { codes: items.map((i) => i.code) }]);
      await client.query('commit');
      const out = await this.pool.query(`select ${COLS} from contestants c where c.id = any($1::uuid[]) order by c.sort_order, c.code`, [ids]);
      return { ok: true, created: out.rows.map(map) };
    } catch (e) {
      await client.query('rollback').catch(() => {});
      if ((e as { code?: string }).code === '23505') return { ok: false, taken: items.map((i) => i.code) };
      throw e;
    } finally {
      client.release();
    }
  }

  async updateContestant(eventId: string, id: string, patch: ContestantPatch, actor: string): Promise<UpdateResult> {
    const sets: string[] = [];
    const vals: unknown[] = [];
    const col: Record<string, string> = { code: 'code', country: 'country', name: 'name', birthDate: 'birth_date', order: 'sort_order', photoKey: 'photo_key', flag: 'flag', active: 'active' };
    for (const [k, v] of Object.entries(patch)) { vals.push(v); sets.push(`${col[k]} = $${vals.length}${k === 'birthDate' ? '::date' : ''}`); }
    vals.push(id, eventId);
    const client = await this.pool.connect();
    try {
      await client.query('begin');
      const r = await client.query(`update contestants set ${sets.join(', ')} where id = $${vals.length - 1} and event_id = $${vals.length} returning id`, vals);
      if (!r.rowCount) { await client.query('rollback'); return { ok: false, reason: 'not_found' }; }
      await client.query(`insert into audit_log(event_id, actor, action, payload) values ($1,$2,'contestant.update',$3)`, [eventId, actor, { id, ...auditChanges(patch) }]);
      await client.query('commit');
    } catch (e) {
      await client.query('rollback').catch(() => {});
      if ((e as { code?: string }).code === '23505') return { ok: false, reason: 'code_taken' };
      throw e;
    } finally {
      client.release();
    }
    const out = await this.pool.query(`select ${COLS} from contestants c where c.id = $1`, [id]);
    return { ok: true, contestant: map(out.rows[0]) };
  }

  async eraseContestant(eventId: string, id: string, actor: string): Promise<EraseResult> {
    const client = await this.pool.connect();
    try {
      await client.query('begin');
      const cur = await client.query(`select photo_key from contestants where id = $1 and event_id = $2 for update`, [id, eventId]);
      if (!cur.rowCount) { await client.query('rollback'); return { ok: false, reason: 'not_found' }; }
      const photoKey = cur.rows[0].photo_key as string | null;
      await client.query(`update contestants set name = code, birth_date = null, photo_key = null where id = $1`, [id]);
      await client.query(`insert into audit_log(event_id, actor, action, payload) values ($1,$2,'contestant.erase',$3)`, [eventId, actor, { id }]);
      await client.query('commit');
      return { ok: true, photoKey };
    } catch (e) {
      await client.query('rollback').catch(() => {});
      throw e;
    } finally {
      client.release();
    }
  }

  async addConsent(eventId: string, id: string, c: ConsentInput, actor: string): Promise<boolean> {
    const client = await this.pool.connect();
    try {
      await client.query('begin');
      const own = await client.query(`select 1 from contestants where id = $1 and event_id = $2`, [id, eventId]);
      if (!own.rowCount) { await client.query('rollback'); return false; }
      await client.query(
        `insert into consent_records(contestant_id, purpose, granted, text_version, method, proof_ref, actor, expires_at) values ($1,$2,$3,$4,$5,$6,$7,$8)`,
        [id, c.purpose, c.granted, c.textVersion, c.method, c.proofRef, actor, c.expiresAt]);
      await client.query(`insert into audit_log(event_id, actor, action, payload) values ($1,$2,$3,$4)`,
        [eventId, actor, c.granted ? 'consent.grant' : 'consent.revoke', { contestantId: id, purpose: c.purpose }]);
      await client.query('commit');
      return true;
    } catch (e) {
      await client.query('rollback').catch(() => {});
      throw e;
    } finally {
      client.release();
    }
  }

  async listConsents(eventId: string, id: string): Promise<ConsentEntry[] | null> {
    const own = await this.pool.query(`select 1 from contestants where id = $1 and event_id = $2`, [id, eventId]);
    if (!own.rowCount) return null;
    const r = await this.pool.query(
      `select id, purpose, granted, text_version, method, proof_ref, actor, ts, expires_at from consent_records where contestant_id = $1 order by id desc`, [id]);
    return r.rows.map((x) => ({ id: Number(x.id), purpose: x.purpose, granted: x.granted, textVersion: x.text_version, method: x.method,
      proofRef: x.proof_ref, actor: x.actor, ts: x.ts, expiresAt: x.expires_at }));
  }
}
