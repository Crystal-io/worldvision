export interface Contestant {
  code: string;
  country: string;
  name: string | null;
  photoUrl: string | null;
  flag?: string;
  order: number;
}

export interface EventPublic {
  eventId: string;
  name?: string;
  window: { status: 'not_open' | 'open' | 'closed'; opensAt: string | null; closesAt: string | null; graceSec: number };
  scoring: { scale: number[]; picksPerBallot: number; allowPartial: boolean };
  locales?: string[];
  texts?: Record<string, string>;
  preselect: string | null;
  voted: boolean;
  contestants: Contestant[];
}

export type BallotOutcome =
  | { kind: 'ok'; status: 'accepted' | 'duplicate'; votedCount: number | null }
  | { kind: 'rejected'; httpStatus: number; code: string; message: string; details?: Record<string, unknown>; retryAfterSec?: number }
  | { kind: 'network' };
