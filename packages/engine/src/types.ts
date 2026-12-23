export interface ScoringConfig {
  picksPerBallot: number; // 1..10 (D-10, D-23)
  scale: number[]; // баллы по местам
  allowPartial: boolean; // D-23
}

export interface Pick {
  contestantId: string;
  points: number;
}

/** Бюллетень, как он хранится: баллы зафиксированы при записи. */
export interface Ballot {
  voteId: string;
  eventId: string;
  roundId: string;
  channel: 'venue' | 'online';
  source: 'audience' | 'jury';
  deviceHash: string;
  picks: Pick[]; // порядок = места
}

export interface TallyRow {
  contestantId: string;
  total: number;
  place: number; // равные места при полной ничьей (D-24)
}

export type Phase = 'live' | 'finale';
export type FinaleStrategy = 'converge_to_max' | 'converge_to_mean' | 'fixed_target';

export interface PresentationConfig {
  equalize: boolean;
  strategy: FinaleStrategy;
  target?: number; // ручное переопределение / fixed_target
}
