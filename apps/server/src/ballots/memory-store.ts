import { GENESIS_HASH, hashBallot, type Ballot, type ChainedBallot } from '@worldvision/engine';
import type { BallotStore, InsertResult, NewBallot, VotingContext } from './types.js';

/** Хранилище в памяти: для тестов сервиса и локальной отладки без БД. */
export class MemoryBallotStore implements BallotStore {
  readonly chain: ChainedBallot[] = [];
  private readonly devices = new Map<string, string>(); // key → voteId
  private readonly voteIds = new Map<string, string>(); // voteId → deviceHash

  constructor(public ctx: VotingContext | null, private readonly contestants: Map<string, string>) {}

  async getContext() { return this.ctx; }
  async contestantsByCode() { return this.contestants; }

  async insertBallot(n: NewBallot): Promise<InsertResult> {
    const count = () => this.chain.filter((c) => !this.isTest.get(c.ballot.voteId)).length;
    const known = this.voteIds.get(n.voteId);
    if (known !== undefined) {
      return known === n.deviceHash ? { kind: 'duplicate', votedCount: count() } : { kind: 'device_conflict' };
    }
    const key = `${n.eventId}|${n.roundId}|venue|${n.deviceHash}`;
    if (!n.isTest && this.devices.has(key)) return { kind: 'device_conflict' };
    const ballot: Ballot = {
      voteId: n.voteId, eventId: n.eventId, roundId: n.roundId, channel: 'venue', source: 'audience',
      deviceHash: n.deviceHash, picks: n.picks,
    };
    const prev = this.chain.at(-1)?.hash ?? GENESIS_HASH;
    this.chain.push({ ballot, prevHash: prev, hash: hashBallot(prev, ballot) });
    this.voteIds.set(n.voteId, n.deviceHash);
    this.isTest.set(n.voteId, n.isTest);
    if (!n.isTest) this.devices.set(key, n.voteId);
    return { kind: 'accepted', votedCount: count() };
  }
  private readonly isTest = new Map<string, boolean>();
}
