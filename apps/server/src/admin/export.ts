import type { FastifyInstance, FastifyReply } from 'fastify';
import { requireRole } from '../auth/routes.js';
import type { AuthService } from '../auth/service.js';
import type { EventStore, ExportBallotRow } from '../event/types.js';
import type { StreamHub } from '../stream/hub.js';

export interface ExportDeps {
  auth: AuthService;
  events: EventStore;
  hub: StreamHub;
  now?: () => number;
}

export const EXPORT_KINDS = ['ballots_csv', 'report', 'audit_log', 'chain_check'] as const;
export type ExportKind = (typeof EXPORT_KINDS)[number];

/**
 * Поле CSV по RFC 4180: кавычки удваиваются, поле берётся в кавычки, если в нём разделитель,
 * кавычка или перевод строки. Ведущие `=+-@` экранируются: иначе Excel и LibreOffice
 * считают такое поле формулой (CSV injection).
 */
export function csvField(value: unknown): string {
  if (value === null || value === undefined) return '';
  let s = String(value);
  if (/^[=+\-@\t\r]/.test(s)) s = "'" + s;
  return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
}

/** Таблица в CSV: CRLF между строками и BOM в начале, чтобы Excel открыл UTF-8 без искажений. */
export function toCsv(header: readonly string[], rows: readonly (readonly unknown[])[]): string {
  const lines = [header.map(csvField).join(','), ...rows.map((r) => r.map(csvField).join(','))];
  return '\uFEFF' + lines.join('\r\n') + '\r\n';
}

const iso = (d: Date) => d.toISOString();

/** Голоса одного бюллетеня в одну ячейку: `1:UA=12 2:PL=10`. Порядок = места. */
const picksCell = (b: ExportBallotRow) =>
  [...b.picks].sort((x, y) => x.rank - y.rank).map((p) => `${p.rank}:${p.code}=${p.points}`).join(' ');

export function ballotsCsv(rows: readonly ExportBallotRow[]): string {
  return toCsv(
    ['seq', 'ballot_id', 'vote_id', 'created_at', 'channel', 'source', 'is_test', 'device_hash', 'picks', 'quarantined', 'quarantine_reason', 'hash'],
    rows.map((b) => [
      b.seq, b.id, b.voteId, iso(b.createdAt), b.channel, b.source, b.isTest, b.deviceHash,
      picksCell(b), b.quarantined, b.quarantineReason, b.hash,
    ]),
  );
}

export function auditCsv(rows: readonly { id: number; ts: Date; actor: string; action: string; payload: Record<string, unknown> }[]): string {
  return toCsv(['id', 'ts', 'actor', 'action', 'payload'], rows.map((a) => [a.id, iso(a.ts), a.actor, a.action, JSON.stringify(a.payload ?? {})]));
}

const slug = (s: string) => (s.normalize('NFKD').replace(/[^\w.-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'event');

function sendFile(reply: FastifyReply, body: string, type: string, filename: string) {
  reply.header('Content-Type', `${type}; charset=utf-8`);
  reply.header('Content-Disposition', `attachment; filename="${filename}"`);
  reply.header('Cache-Control', 'no-store');
  return reply.send(body);
}

export function registerExport(app: FastifyInstance, d: ExportDeps): void {
  // Выгрузку читают администратор и аудитор; режиссёру во время шоу она не нужна (Q-14).
  const readExport = { preHandler: requireRole(d.auth, 'admin', 'auditor') };
  const now = d.now ?? Date.now;

  app.get<{ Querystring: { kind?: string } }>('/api/admin/export', readExport, async (req, reply) => {
    const kind = req.query.kind;
    if (!kind || !(EXPORT_KINDS as readonly string[]).includes(kind)) {
      return reply.code(422).send({ code: 'validation', message: `kind: один из ${EXPORT_KINDS.join(', ')}` });
    }
    const i = await d.hub.inspect();
    if (!i) return reply.code(404).send({ code: 'no_active_event', message: 'Активного события нет' });
    const view = i.view;
    const stamp = new Date(now()).toISOString().replace(/[:.]/g, '-');
    const base = `${slug(view.name)}-${stamp}`;
    const actor = req.staff!.username;

    if (kind === 'chain_check') {
      const c = await d.events.checkChain(view.eventId);
      await d.events.audit(view.eventId, actor, 'export.chain_check', { ok: c.ok, count: c.count });
      reply.header('Cache-Control', 'no-store');
      return c;
    }

    if (kind === 'audit_log') {
      const rows = await d.events.exportAudit(view.eventId);
      await d.events.audit(view.eventId, actor, 'export.audit_log', { rows: rows.length });
      return sendFile(reply, auditCsv(rows), 'text/csv', `audit-${base}.csv`);
    }

    const ballots = await d.events.exportBallots(view.eventId);

    if (kind === 'ballots_csv') {
      await d.events.audit(view.eventId, actor, 'export.ballots_csv', { rows: ballots.length });
      return sendFile(reply, ballotsCsv(ballots), 'text/csv', `ballots-${base}.csv`);
    }

    // kind === 'report': raw рядом с тем, что показано на табло, плюс отпечаток журнала (S-14).
    const chain = await d.events.checkChain(view.eventId);
    const shown = new Map(i.rows.map((r) => [r.code, r]));
    const rawPlaces = [...i.rows].map((r) => r.code).sort((a, b) => (i.raw[b] ?? 0) - (i.raw[a] ?? 0) || (a < b ? -1 : 1));
    const place = new Map<string, number>();
    rawPlaces.forEach((code, idx) => {
      const prev = idx > 0 ? rawPlaces[idx - 1]! : null;
      place.set(code, prev !== null && (i.raw[prev] ?? 0) === (i.raw[code] ?? 0) ? place.get(prev)! : idx + 1); // полная ничья — одно место (D-24)
    });
    const live = ballots.filter((b) => !b.isTest);
    const test = ballots.length - live.length;
    const counted = view.eventStatus === 'rehearsal' ? ballots.filter((b) => b.isTest) : live;
    const report = {
      generatedAt: new Date(now()).toISOString(),
      generatedBy: actor,
      event: {
        id: view.eventId, name: view.name, status: view.eventStatus, roundId: view.roundId,
        window: { status: view.windowStatus, opensAt: view.opensAt?.toISOString() ?? null, closesAt: view.closesAt?.toISOString() ?? null },
      },
      presentation: {
        mode: i.body.mode, phase: i.body.phase, scene: i.body.scene, overlay: i.body.overlay,
        equalize: view.config.features?.equalize === true
          ? { strategy: view.config.equalize?.strategy ?? 'converge_to_max', target: view.config.equalize?.target ?? null }
          : null,
      },
      scoring: {
        scale: view.config.scoring?.scale ?? null,
        picksPerBallot: view.config.scoring?.picksPerBallot ?? null,
      },
      ballots: {
        total: ballots.length, live: live.length, test, counted: counted.length,
        quarantined: counted.filter((b) => b.quarantined).length,
      },
      // raw — истинные баллы журнала, display — то, что видит зал. В режиме real они совпадают.
      results: view.contestants.map((c) => {
        const row = shown.get(c.code);
        return {
          code: c.code, country: c.country, name: c.name,
          rawScore: i.raw[c.code] ?? 0,
          rawPlace: place.get(c.code) ?? null,
          displayScore: row?.score ?? null,
          displayRank: row?.rank ?? null,
        };
      }).sort((a, b) => (a.rawPlace ?? 1e9) - (b.rawPlace ?? 1e9) || (a.code < b.code ? -1 : 1)),
      chain,
    };
    await d.events.audit(view.eventId, actor, 'export.report', { chainOk: chain.ok, ballots: ballots.length });
    return sendFile(reply, JSON.stringify(report, null, 2), 'application/json', `report-${base}.json`);
  });
}
