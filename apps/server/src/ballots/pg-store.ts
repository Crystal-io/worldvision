import { hashBallot, type Ballot } from '@worldvision/engine';
import type pg from 'pg';
import type { BallotStore, InsertResult, NewBallot, VotingContext } from './types.js';

export class PgBallotStore implements BallotStore {
  constructor(private readonly pool: pg.Pool) {}

  async getContext(): Promise<VotingContext | null> {
    const r = await this.pool.query(
      `select e.id as event_id, e.status as event_status, e.config,
              r.id as round_id, r.status as wstatus, r.closes_at
         from events e join rounds r on r.event_id = e.id and r.kind = 'general'
        where e.status in ('rehearsal','live')
        order by e.created_at desc limit 1`,
    );
    const row = r.rows[0];
    if (!row) return null;
    const cfg = row.config ?? {};
    return {
      eventId: row.event_id,
      eventStatus: row.event_status,
      roundId: row.round_id,
      windowStatus: row.wstatus,
      closedAt: row.wstatus === 'closed' ? row.closes_at : null,
      scoring: {
        picksPerBallot: cfg.scoring?.picksPerBallot ?? 5,
        scale: cfg.scoring?.scale ?? [12, 10, 8, 7, 6, 5, 4, 3, 2, 1],
        allowPartial: cfg.scoring?.allowPartial ?? false,
      },
      graceSec: cfg.voting?.graceSec ?? 5,
      showVotedCount: cfg.features?.showVotedCount ?? true,
    };
  }

  async contestantsByCode(eventId: string): Promise<Map<string, string>> {
    const r = await this.pool.query('select code, id from contestants where event_id = $1 and active', [eventId]);
    return new Map(r.rows.map((x) => [x.code as string, x.id as string]));
  }

  async insertBallot(n: NewBallot): Promise<InsertResult> {
    const c = await this.pool.connect();
    // Счётчик проголосовавших держим строкой, а не count(*) по журналу: подсчёт идёт под
    // блокировкой головы цепочки и сериализует все записи (нагрузочный прогон 23.12.2026).
    const readCount = async () =>
      Number((await c.query(
        'select votes from ballot_counters where event_id=$1 and round_id=$2 and is_test=$3',
        [n.eventId, n.roundId, n.isTest])).rows[0]?.votes ?? 0);
    try {
      await c.query('begin');
      // Голова цепочки: создать при первом голосе и заблокировать (один писатель, ADR-008).
      await c.query('insert into chain_heads(event_id, last_hash) values ($1, $2) on conflict do nothing', [n.eventId, Buffer.alloc(32)]);
      const head = await c.query('select last_hash from chain_heads where event_id = $1 for update', [n.eventId]);

      const dup = await c.query('select device_hash from ballots where vote_id = $1', [n.voteId]);
      if (dup.rowCount) {
        const same = (dup.rows[0].device_hash as Buffer).toString('hex') === n.deviceHash;
        const votedCount = same ? await readCount() : 0;
        await c.query('rollback');
        return same ? { kind: 'duplicate', votedCount } : { kind: 'device_conflict' };
      }

      const prevHex = (head.rows[0].last_hash as Buffer).toString('hex');
      const forHash: Ballot = {
        voteId: n.voteId, eventId: n.eventId, roundId: n.roundId, channel: 'venue', source: 'audience',
        deviceHash: n.deviceHash, picks: n.picks,
      };
      const hashHex = hashBallot(prevHex, forHash);

      let id: string;
      let seq: string;
      try {
        const ins = await c.query(
          `insert into ballots (event_id, round_id, channel, source, device_hash, vote_id, is_test, prev_hash, hash)
           values ($1,$2,'venue','audience',$3,$4,$5,$6,$7) returning id, seq`,
          [n.eventId, n.roundId, Buffer.from(n.deviceHash, 'hex'), n.voteId, n.isTest, Buffer.from(prevHex, 'hex'), Buffer.from(hashHex, 'hex')],
        );
        id = ins.rows[0].id;
        seq = ins.rows[0].seq;
      } catch (e) {
        await c.query('rollback');
        if ((e as { code?: string }).code === '23505') {
          const constraint = (e as { constraint?: string }).constraint;
          if (constraint === 'ballots_dedup_audience') return { kind: 'device_conflict' };
        }
        throw e;
      }
      // Все выборы одним запросом: каждый лишний round-trip здесь удерживает блокировку цепочки.
      await c.query(
        `insert into ballot_picks (ballot_id, event_id, rank, contestant_id, points)
         select $1, $2, r.rank, r.contestant_id::uuid, r.points
           from unnest($3::int[], $4::text[], $5::int[]) as r(rank, contestant_id, points)`,
        [id, n.eventId, n.picks.map((_, i) => i + 1), n.picks.map((p) => p.contestantId), n.picks.map((p) => p.points)],
      );
      await c.query('update chain_heads set last_seq = $2, last_hash = $3 where event_id = $1', [n.eventId, seq, Buffer.from(hashHex, 'hex')]);
      const votedCount = Number((await c.query(
        `insert into ballot_counters (event_id, round_id, is_test, votes) values ($1,$2,$3,1)
         on conflict (event_id, round_id, is_test) do update set votes = ballot_counters.votes + 1
         returning votes`,
        [n.eventId, n.roundId, n.isTest])).rows[0].votes);
      await c.query('commit'); // ответ «принято» — только после COMMIT (RPO = 0)
      return { kind: 'accepted', votedCount };
    } catch (e) {
      await c.query('rollback').catch(() => undefined);
      throw e;
    } finally {
      c.release();
    }
  }
}
