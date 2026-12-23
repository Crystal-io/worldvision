import type pg from 'pg';
import { verifyChain, type ChainedBallot } from '@worldvision/engine';
import type { AuditRow, BallotStats, BallotSummary, ChainCheck, CodeCounts, ExportBallotRow, QuarantineResult, EventStore, EventView } from './types.js';

export class PgEventStore implements EventStore {
  constructor(private readonly pool: pg.Pool) {}

  async getEventView(): Promise<EventView | null> {
    const r = await this.pool.query(
      `select e.id as event_id, e.name, e.status as event_status, e.config,
              r.id as round_id, r.status as wstatus, r.opens_at, r.closes_at
         from events e join rounds r on r.event_id = e.id and r.kind = 'general'
        where e.status in ('rehearsal','live')
        order by e.created_at desc limit 1`,
    );
    const e = r.rows[0];
    if (!e) return null;
    const c = await this.pool.query(
      `select c.code, c.country, c.name, c.photo_key, c.flag, c.sort_order,
              coalesce(nc.active, false) as name_ok, coalesce(ph.active, false) as photo_ok
         from contestants c
         left join contestant_consent nc on nc.contestant_id = c.id and nc.purpose = 'name_country'
         left join contestant_consent ph on ph.contestant_id = c.id and ph.purpose = 'photo'
        where c.event_id = $1 and c.active
        order by c.sort_order`,
      [e.event_id],
    );
    return {
      eventId: e.event_id,
      name: e.name,
      eventStatus: e.event_status,
      roundId: e.round_id,
      windowStatus: e.wstatus,
      opensAt: e.opens_at,
      closesAt: e.closes_at,
      config: e.config ?? {},
      contestants: c.rows.map((x) => ({
        code: x.code, country: x.country, name: x.name, photoKey: x.photo_key, flag: x.flag,
        order: x.sort_order, nameConsent: x.name_ok, photoConsent: x.photo_ok,
      })),
    };
  }

  async getPointCounts(v: EventView): Promise<CodeCounts> {
    // Свой запрос, а не представление valid_ballots: в репетиции голоса тестовые (is_test), и табло должно их показывать.
    const r = await this.pool.query(
      `select c.code, p.points, count(*)::int as n
         from ballots b
         left join lateral (select quarantined from ballot_flags f where f.ballot_id = b.id order by ts desc limit 1) lf on true
         join ballot_picks p on p.ballot_id = b.id
         join contestants c on c.id = p.contestant_id
        where b.event_id = $1 and b.round_id = $2 and b.source = 'audience' and b.is_test = $3
          and coalesce(lf.quarantined, false) = false
        group by c.code, p.points`,
      [v.eventId, v.roundId, v.eventStatus === 'rehearsal'],
    );
    const out: CodeCounts = new Map();
    for (const x of r.rows) {
      const m = out.get(x.code) ?? new Map<number, number>();
      m.set(Number(x.points), Number(x.n));
      out.set(x.code, m);
    }
    return out;
  }

  async transitionWindow(v: EventView, action: 'open' | 'close', actor: string): Promise<boolean> {
    const client = await this.pool.connect();
    try {
      await client.query('begin');
      const r = action === 'open'
        ? await client.query(`update rounds set status='open', opens_at=now() where id=$1 and status='not_open'`, [v.roundId])
        : await client.query(`update rounds set status='closed', closes_at=now() where id=$1 and status='open'`, [v.roundId]);
      if ((r.rowCount ?? 0) === 0) { await client.query('rollback'); return false; }
      await client.query(`insert into audit_log(event_id, actor, action, payload) values ($1,$2,$3,$4)`,
        [v.eventId, actor, `window.${action}`, { roundId: v.roundId }]);
      await client.query('commit');
      return true;
    } catch (e) {
      await client.query('rollback').catch(() => {});
      throw e;
    } finally {
      client.release();
    }
  }

  async audit(eventId: string, actor: string, action: string, payload: Record<string, unknown> = {}): Promise<void> {
    await this.pool.query(`insert into audit_log(event_id, actor, action, payload) values ($1,$2,$3,$4)`, [eventId, actor, action, payload]);
  }

  async getBallotStats(v: EventView): Promise<BallotStats> {
    const r = await this.pool.query(
      `select count(*)::int as ballots, count(*) filter (where coalesce(lf.quarantined,false))::int as quarantined
         from ballots b
         left join lateral (select quarantined from ballot_flags f where f.ballot_id = b.id order by ts desc limit 1) lf on true
        where b.event_id = $1 and b.round_id = $2 and b.source = 'audience' and b.is_test = $3`,
      [v.eventId, v.roundId, v.eventStatus === 'rehearsal'],
    );
    return { ballots: r.rows[0].ballots, quarantined: r.rows[0].quarantined };
  }

  async listBallots(v: EventView, o: { limit: number; onlyQuarantined?: boolean }): Promise<BallotSummary[]> {
    const r = await this.pool.query(
      `select b.id, b.seq, b.created_at, encode(substring(b.device_hash from 1 for 4),'hex') as device,
              coalesce(lf.quarantined,false) as quarantined, lf.reason,
              (select json_agg(json_build_object('code', c.code, 'points', p.points) order by p.rank)
                 from ballot_picks p join contestants c on c.id = p.contestant_id where p.ballot_id = b.id) as picks
         from ballots b
         left join lateral (select quarantined, reason from ballot_flags f where f.ballot_id = b.id order by ts desc, id desc limit 1) lf on true
        where b.event_id=$1 and b.round_id=$2 and b.source='audience' and b.is_test=$3
          and (not $4 or coalesce(lf.quarantined,false))
        order by b.seq desc limit $5`,
      [v.eventId, v.roundId, v.eventStatus === 'rehearsal', o.onlyQuarantined === true, o.limit],
    );
    return r.rows.map((x) => ({ id: x.id, seq: Number(x.seq), createdAt: x.created_at, device: x.device, picks: x.picks ?? [], quarantined: x.quarantined, reason: x.reason }));
  }

  async setQuarantine(v: EventView, p: { ids: string[]; quarantined: boolean; reason: string; actor: string; approvedBy?: string }): Promise<QuarantineResult> {
    const client = await this.pool.connect();
    try {
      await client.query('begin');
      // строки бюллетеней блокировать нельзя (append-only): пометки одного события сериализуем advisory-блокировкой
      await client.query('select pg_advisory_xact_lock(hashtext($1))', [`quarantine:${v.eventId}`]);
      const cur = await client.query(
        `select b.id, coalesce(lf.quarantined,false) as q
           from ballots b
           left join lateral (select quarantined from ballot_flags f where f.ballot_id = b.id order by ts desc, id desc limit 1) lf on true
          where b.id = any($1::uuid[]) and b.event_id=$2 and b.round_id=$3 and b.source='audience' and b.is_test=$4`,
        [p.ids, v.eventId, v.roundId, v.eventStatus === 'rehearsal'],
      );
      const known = new Map<string, boolean>(cur.rows.map((x) => [x.id, x.q]));
      const notFound = p.ids.filter((i) => !known.has(i));
      const toChange = [...known].filter(([, q]) => q !== p.quarantined).map(([id]) => id);
      for (const id of toChange) {
        await client.query(
          `insert into ballot_flags(ballot_id, event_id, quarantined, reason, actor, approved_by) values ($1,$2,$3,$4,$5,$6)`,
          [id, v.eventId, p.quarantined, p.reason, p.actor, p.approvedBy ?? null],
        );
      }
      if (toChange.length) {
        await client.query(`insert into audit_log(event_id, actor, action, payload) values ($1,$2,$3,$4)`,
          [v.eventId, p.actor, p.quarantined ? 'quarantine.on' : 'quarantine.off', { ballotIds: toChange, reason: p.reason, approvedBy: p.approvedBy ?? null }]);
      }
      await client.query('commit');
      return { changed: toChange.length, notFound };
    } catch (e) {
      await client.query('rollback').catch(() => {});
      throw e;
    } finally {
      client.release();
    }
  }

  async listAudit(eventId: string, limit: number): Promise<AuditRow[]> {
    const r = await this.pool.query(`select id, ts, actor, action, payload from audit_log where event_id=$1 or event_id is null order by id desc limit $2`, [eventId, limit]);
    return r.rows.map((x) => ({ id: Number(x.id), ts: x.ts, actor: x.actor, action: x.action, payload: x.payload }));
  }

  async checkChain(eventId: string): Promise<ChainCheck> {
    const r = await this.pool.query(
      `select b.seq, b.vote_id, b.event_id, b.round_id, b.channel, b.source, b.device_hash, b.prev_hash, b.hash,
              (select json_agg(json_build_object('contestantId', p.contestant_id, 'points', p.points) order by p.rank)
                 from ballot_picks p where p.ballot_id = b.id) as picks
         from ballots b where b.event_id = $1 order by b.seq`,
      [eventId],
    );
    const chain: ChainedBallot[] = r.rows.map((x) => ({
      ballot: { voteId: x.vote_id, eventId: x.event_id, roundId: x.round_id, channel: x.channel, source: x.source,
                deviceHash: x.device_hash ? (x.device_hash as Buffer).toString('hex') : '', picks: x.picks ?? [] },
      prevHash: (x.prev_hash as Buffer).toString('hex'),
      hash: (x.hash as Buffer).toString('hex'),
    }));
    const bad = verifyChain(chain);
    return {
      ok: bad === -1,
      count: chain.length,
      brokenAtSeq: bad === -1 ? null : Number(r.rows[bad]!.seq),
      lastHash: chain.length ? chain[chain.length - 1]!.hash : null,
    };
  }

  async exportBallots(eventId: string): Promise<ExportBallotRow[]> {
    const r = await this.pool.query(
      `select b.id, b.seq, b.vote_id, b.created_at, b.channel, b.source, b.is_test,
              encode(b.device_hash,'hex') as device_hash, encode(b.hash,'hex') as hash,
              coalesce(lf.quarantined,false) as quarantined, lf.reason,
              (select json_agg(json_build_object('rank', p.rank, 'code', c.code, 'points', p.points) order by p.rank)
                 from ballot_picks p join contestants c on c.id = p.contestant_id where p.ballot_id = b.id) as picks
         from ballots b
         left join lateral (select quarantined, reason from ballot_flags f where f.ballot_id = b.id order by ts desc, id desc limit 1) lf on true
        where b.event_id = $1
        order by b.seq`,
      [eventId],
    );
    return r.rows.map((x) => ({
      seq: Number(x.seq), id: x.id, voteId: x.vote_id, createdAt: x.created_at,
      channel: x.channel, source: x.source, isTest: x.is_test,
      deviceHash: x.device_hash ?? '', picks: x.picks ?? [],
      quarantined: x.quarantined, quarantineReason: x.reason ?? null, hash: x.hash,
    }));
  }

  async exportAudit(eventId: string): Promise<AuditRow[]> {
    const r = await this.pool.query(
      `select id, ts, actor, action, payload from audit_log where event_id=$1 or event_id is null order by id`,
      [eventId],
    );
    return r.rows.map((x) => ({ id: Number(x.id), ts: x.ts, actor: x.actor, action: x.action, payload: x.payload }));
  }

  async hasVoted(v: EventView, deviceHashHex: string): Promise<boolean> {
    const r = await this.pool.query(
      `select 1 from ballots where event_id=$1 and round_id=$2 and channel='venue' and source='audience'
          and device_hash=$3 and is_test=$4 limit 1`,
      [v.eventId, v.roundId, Buffer.from(deviceHashHex, 'hex'), v.eventStatus === 'rehearsal'],
    );
    return (r.rowCount ?? 0) > 0;
  }
}
