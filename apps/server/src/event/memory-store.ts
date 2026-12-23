import type { AuditRow, BallotSummary, ChainCheck, CodeCounts, EventStore, EventView, ExportBallotRow } from './types.js';

export class MemoryEventStore implements EventStore {
  readonly voters = new Set<string>();
  calls = 0;
  countsCalls = 0;
  counts: CodeCounts = new Map();
  constructor(public view: EventView | null) {}
  async getEventView() { this.calls++; return this.view; }
  async getPointCounts() { this.countsCalls++; return this.counts; }
  readonly auditLog: { eventId: string; actor: string; action: string; payload: Record<string, unknown> }[] = [];
  stats = { ballots: 0, quarantined: 0 };
  async transitionWindow(v: EventView, action: 'open' | 'close', _actor: string) {
    if (!this.view) return false;
    const from = action === 'open' ? 'not_open' : 'open';
    if (this.view.windowStatus !== from) return false;
    this.view = { ...this.view, windowStatus: action === 'open' ? 'open' : 'closed', ...(action === 'open' ? { opensAt: new Date() } : { closesAt: new Date() }) };
    return true;
  }
  async audit(eventId: string, actor: string, action: string, payload: Record<string, unknown> = {}) { this.auditLog.push({ eventId, actor, action, payload }); }
  async getBallotStats() { return this.stats; }
  ballots: BallotSummary[] = [];
  chain: ChainCheck = { ok: true, count: 0, brokenAtSeq: null, lastHash: null };
  exported: ExportBallotRow[] = [];
  async listBallots(_v: EventView, o: { limit: number; onlyQuarantined?: boolean }) {
    return this.ballots.filter((b) => !o.onlyQuarantined || b.quarantined).slice(0, o.limit);
  }
  async setQuarantine(_v: EventView, p: { ids: string[]; quarantined: boolean; reason: string; actor: string; approvedBy?: string }) {
    const by = new Map(this.ballots.map((b) => [b.id, b]));
    const notFound = p.ids.filter((i) => !by.has(i));
    let changed = 0;
    for (const id of p.ids) {
      const b = by.get(id);
      if (b && b.quarantined !== p.quarantined) { b.quarantined = p.quarantined; b.reason = p.reason; changed++; }
    }
    this.stats = { ballots: this.ballots.length, quarantined: this.ballots.filter((b) => b.quarantined).length };
    this.auditLog.push({ eventId: 'e', actor: p.actor, action: p.quarantined ? 'quarantine.on' : 'quarantine.off', payload: { ids: p.ids, reason: p.reason, approvedBy: p.approvedBy ?? null } });
    return { changed, notFound };
  }
  async listAudit(_eventId: string, limit: number): Promise<AuditRow[]> {
    return this.auditLog.slice(-limit).reverse().map((a, i) => ({ id: i, ts: new Date(), actor: a.actor, action: a.action, payload: a.payload }));
  }
  async checkChain() { return this.chain; }
  async exportBallots(_eventId: string): Promise<ExportBallotRow[]> { return this.exported; }
  async exportAudit(_eventId: string): Promise<AuditRow[]> {
    return this.auditLog.map((a, i) => ({ id: i + 1, ts: new Date(0), actor: a.actor, action: a.action, payload: a.payload }));
  }
  async hasVoted(_v: EventView, deviceHash: string) { return this.voters.has(deviceHash); }
}
