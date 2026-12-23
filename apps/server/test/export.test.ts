import { describe, it, expect } from 'vitest';
import { buildApp } from '../src/app.js';
import { MemoryBallotStore } from '../src/ballots/memory-store.js';
import { MemoryEventStore } from '../src/event/memory-store.js';
import { StreamHub } from '../src/stream/hub.js';
import type { EventView, ExportBallotRow } from '../src/event/types.js';
import { AuthService } from '../src/auth/service.js';
import { MemoryAuthStore } from '../src/auth/memory-store.js';
import { hashPassword, totpCode, totpStep } from '../src/auth/crypto.js';
import type { Role } from '../src/auth/types.js';
import { ballotsCsv, csvField, toCsv } from '../src/admin/export.js';

const SECRET = 'JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP';

const view = (over: Partial<EventView> = {}): EventView => ({
  eventId: 'e', name: 'WorldVision Demo', eventStatus: 'live', roundId: 'r',
  windowStatus: 'closed', opensAt: new Date('2026-12-23T10:00:00Z'), closesAt: new Date('2026-12-23T10:05:00Z'),
  config: { locales: ['ru'], scoring: { scale: [12, 10, 8, 7, 6], picksPerBallot: 5, allowPartial: false } },
  contestants: ['AA', 'BB', 'CC'].map((code, i) => ({
    code, country: 'XX', name: `Имя ${code}`, photoKey: null, flag: null, order: i + 1, nameConsent: true, photoConsent: false,
  })),
  ...over,
});

const ballot = (over: Partial<ExportBallotRow> = {}): ExportBallotRow => ({
  seq: 1, id: 'b1', voteId: 'v1', createdAt: new Date('2026-12-23T10:01:00Z'),
  channel: 'venue', source: 'audience', isTest: false, deviceHash: 'aa'.repeat(32),
  picks: [{ rank: 1, code: 'AA', points: 12 }, { rank: 2, code: 'BB', points: 10 }],
  quarantined: false, quarantineReason: null, hash: 'cc'.repeat(32),
  ...over,
});

const clock = { t: Date.parse('2026-12-23T10:06:00Z') };

async function setup(roles: Role[] = ['admin'], v: EventView | null = view()) {
  clock.t = Date.parse('2026-12-23T10:06:00Z');
  const events = new MemoryEventStore(v);
  const hub = new StreamHub({ events, viewRefreshMs: 1, refreshMs: 1, now: () => clock.t });
  const authStore = new MemoryAuthStore();
  await authStore.createUser({ username: 'boss', passwordHash: await hashPassword('pw-pw-pw'), totpSecret: SECRET, roles });
  const auth = new AuthService({ store: authStore, cookieSecure: false });
  const app = buildApp({
    store: new MemoryBallotStore() as any, verifyChallenge: async () => true, deviceHashSecret: 'secret-secret',
    limits: { ip: { allow: () => true }, device: { allow: () => true } } as any,
    checkDb: async () => true, stream: hub, control: { events }, auth,
  });
  const lr = await app.inject({ method: 'POST', url: '/api/auth/login', payload: { username: 'boss', password: 'pw-pw-pw', code: totpCode(SECRET, totpStep(Date.now())) } });
  const cookie = String(lr.headers['set-cookie']).split(';')[0]!;
  const get = (kind: string) => app.inject({ method: 'GET', url: `/api/admin/export?kind=${kind}`, headers: { cookie } });
  return { events, hub, app, get, cookie };
}

describe('CSV', () => {
  it('экранирует кавычки, запятые и переводы строк', () => {
    expect(csvField('а,б')).toBe('"а,б"');
    expect(csvField('он сказал "нет"')).toBe('"он сказал ""нет"""');
    expect(csvField('две\nстроки')).toBe('"две\nстроки"');
    expect(csvField(null)).toBe('');
    expect(csvField(12)).toBe('12');
  });
  it('обезвреживает формулы Excel', () => {
    expect(csvField('=1+1')).toBe("'=1+1");
    expect(csvField('-ЗНАЧ')).toBe("'-ЗНАЧ");
    expect(csvField('+7 900')).toBe("'+7 900");
    expect(csvField('@user')).toBe("'@user");
  });
  it('BOM в начале и CRLF между строками', () => {
    const csv = toCsv(['a', 'b'], [[1, 2]]);
    expect(csv.startsWith('\uFEFF')).toBe(true);
    expect(csv).toBe('\uFEFFa,b\r\n1,2\r\n');
  });
  it('голоса бюллетеня — одной ячейкой по местам', () => {
    const csv = ballotsCsv([ballot({ picks: [{ rank: 2, code: 'BB', points: 10 }, { rank: 1, code: 'AA', points: 12 }] })]);
    expect(csv).toContain('1:AA=12 2:BB=10');
  });
});

describe('/api/admin/export: доступ', () => {
  it('без сессии — 401', async () => {
    const { app } = await setup();
    expect((await app.inject({ method: 'GET', url: '/api/admin/export?kind=report' })).statusCode).toBe(401);
  });
  it('режиссёру нельзя, аудитору можно', async () => {
    expect((await (await setup(['director'])).get('report')).statusCode).toBe(403);
    expect((await (await setup(['auditor'])).get('report')).statusCode).toBe(200);
  });
  it('неизвестный kind — 422, без kind — 422', async () => {
    const { get, app, cookie } = await setup();
    expect((await get('ballots')).statusCode).toBe(422);
    expect((await app.inject({ method: 'GET', url: '/api/admin/export', headers: { cookie } })).statusCode).toBe(422);
  });
  it('без активного события — 404', async () => {
    expect((await (await setup(['admin'], null)).get('report')).statusCode).toBe(404);
  });
});

describe('/api/admin/export: выгрузки', () => {
  it('ballots_csv отдаёт файл со всеми бюллетенями и псевдонимом устройства', async () => {
    const { events, get } = await setup();
    events.exported = [ballot(), ballot({ seq: 2, id: 'b2', voteId: 'v2', isTest: true, quarantined: true, quarantineReason: 'повтор' })];
    const r = await get('ballots_csv');
    expect(r.statusCode).toBe(200);
    expect(r.headers['content-type']).toContain('text/csv');
    expect(r.headers['content-disposition']).toMatch(/attachment; filename="ballots-WorldVision-Demo-.*\.csv"/);
    const lines = r.body.replace('\uFEFF', '').trim().split('\r\n');
    expect(lines[0]).toBe('seq,ballot_id,vote_id,created_at,channel,source,is_test,device_hash,picks,quarantined,quarantine_reason,hash');
    expect(lines).toHaveLength(3);
    expect(lines[1]).toContain('aa'.repeat(32)); // только HMAC, исходного deviceId и IP в выгрузке нет
    expect(lines[2]).toContain('повтор');
    expect(r.body).not.toContain('deviceId');
    expect(events.auditLog.at(-1)).toMatchObject({ actor: 'boss', action: 'export.ballots_csv' });
  });

  it('audit_log отдаёт журнал действий в CSV', async () => {
    const { events, get } = await setup();
    await events.audit('e', 'boss', 'window.open', { roundId: 'r' });
    const r = await get('audit_log');
    expect(r.statusCode).toBe(200);
    expect(r.headers['content-disposition']).toMatch(/^attachment; filename="audit-/);
    const lines = r.body.replace('\uFEFF', '').trim().split('\r\n');
    expect(lines[0]).toBe('id,ts,actor,action,payload');
    expect(lines[1]).toContain('window.open');
    expect(lines[1]).toContain('"{""roundId"":""r""}"');
  });

  it('chain_check отдаёт результат проверки и пишет его в аудит', async () => {
    const { events, get } = await setup();
    events.chain = { ok: false, count: 7, brokenAtSeq: 3, lastHash: 'ff'.repeat(32) };
    const r = await get('chain_check');
    expect(r.json()).toEqual({ ok: false, count: 7, brokenAtSeq: 3, lastHash: 'ff'.repeat(32) });
    expect(events.auditLog.at(-1)).toMatchObject({ action: 'export.chain_check', payload: { ok: false, count: 7 } });
  });

  it('report: raw рядом с display, места по ничьей, отпечаток журнала', async () => {
    const { events, hub, get } = await setup();
    events.counts = new Map([
      ['AA', new Map([[12, 2]])],            // 24
      ['BB', new Map([[12, 1], [10, 1]])],   // 22
      ['CC', new Map([[10, 1], [12, 1]])],   // 22 — полная ничья с BB
    ]);
    events.chain = { ok: true, count: 4, brokenAtSeq: null, lastHash: 'ab'.repeat(32) };
    events.exported = [ballot(), ballot({ seq: 2, id: 'b2', voteId: 'v2', isTest: true }), ballot({ seq: 3, id: 'b3', voteId: 'v3', quarantined: true })];
    hub.markDirty();
    const r = await get('report');
    expect(r.statusCode).toBe(200);
    expect(r.headers['content-type']).toContain('application/json');
    expect(r.headers['content-disposition']).toMatch(/^attachment; filename="report-/);
    const rep = r.json();
    expect(rep.event).toMatchObject({ id: 'e', name: 'WorldVision Demo', status: 'live' });
    expect(rep.generatedBy).toBe('boss');
    expect(rep.scoring).toEqual({ scale: [12, 10, 8, 7, 6], picksPerBallot: 5 });
    expect(rep.ballots).toEqual({ total: 3, live: 2, test: 1, counted: 2, quarantined: 1 });
    expect(rep.presentation).toMatchObject({ mode: 'real', phase: 'live', equalize: null });
    expect(rep.chain).toEqual({ ok: true, count: 4, brokenAtSeq: null, lastHash: 'ab'.repeat(32) });
    expect(rep.results.map((x: any) => [x.code, x.rawScore, x.rawPlace])).toEqual([['AA', 24, 1], ['BB', 22, 2], ['CC', 22, 2]]);
    // режим real: на табло ровно то же, что в журнале
    for (const x of rep.results) expect(x.displayScore).toBe(x.rawScore);
    expect(events.auditLog.at(-1)).toMatchObject({ action: 'export.report' });
  });

  it('report в режиме «Все вместе»: display расходится с raw, raw остаётся настоящим', async () => {
    const { events, hub, get } = await setup(['admin'], view({ config: {
      locales: ['ru'], scoring: { scale: [12, 10], picksPerBallot: 2, allowPartial: false },
      features: { equalize: true }, equalize: { strategy: 'converge_to_max' },
    } }));
    events.counts = new Map([['AA', new Map([[12, 1]])], ['BB', new Map([[10, 1]])], ['CC', new Map()]]);
    hub.markDirty();
    await hub.inspect();
    await hub.startFinale(20);
    clock.t += 20_000;               // финал доигран: t = 1, все сошлись к максимуму
    const rep = (await get('report')).json();
    expect(rep.presentation).toMatchObject({ mode: 'equalize', phase: 'finale', equalize: { strategy: 'converge_to_max' } });
    expect(rep.results.map((x: any) => x.rawScore)).toEqual([12, 10, 0]);
    expect(rep.results.every((x: any) => x.displayScore === 12)).toBe(true);
  });

  it('в репетиции считаются тестовые бюллетени', async () => {
    const { events, get } = await setup(['admin'], view({ eventStatus: 'rehearsal' }));
    events.exported = [ballot({ isTest: true }), ballot({ seq: 2, id: 'b2', voteId: 'v2', isTest: false })];
    const rep = (await get('report')).json();
    expect(rep.ballots).toMatchObject({ total: 2, live: 1, test: 1, counted: 1 });
  });
});
