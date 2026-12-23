import type { Pick, ScoringConfig } from '@worldvision/engine';

export type WindowStatus = 'not_open' | 'open' | 'closed';

/** Текущее событие, раунд и настройки, нужные для приёма бюллетеня. */
export interface VotingContext {
  eventId: string;
  eventStatus: 'rehearsal' | 'live';
  roundId: string;
  windowStatus: WindowStatus;
  /** Для closed: момент фактического закрытия окна (rounds.closes_at). */
  closedAt: Date | null;
  scoring: ScoringConfig;
  graceSec: number;
  showVotedCount: boolean;
}

export interface NewBallot {
  voteId: string;
  eventId: string;
  roundId: string;
  deviceHash: string; // hex
  isTest: boolean;
  picks: Pick[];
}

export type InsertResult =
  | { kind: 'accepted'; votedCount: number }
  | { kind: 'duplicate'; votedCount: number }
  | { kind: 'device_conflict' };

export interface BallotStore {
  getContext(): Promise<VotingContext | null>;
  /** code → id активных участников события */
  contestantsByCode(eventId: string): Promise<Map<string, string>>;
  /** Атомарно: блокировка головы цепочки, хэш, запись, обновление головы. */
  insertBallot(b: NewBallot): Promise<InsertResult>;
}
