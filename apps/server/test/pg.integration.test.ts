import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import EmbeddedPostgres from 'embedded-postgres';
import pg from 'pg';
import { GENESIS_HASH, hashBallot, type ChainedBallot } from '@worldvision/engine';
import { buildApp } from '../src/app.js';
import { PgBallotStore } from '../src/ballots/pg-store.js';
import { PgEventStore } from '../src/event/pg-store.js';
import { PgAuthStore } from '../src/auth/pg-store.js';
import { PgAdminStore } from '../src/admin/pg-store.js';
import { defaultConfig } from '../src/admin/config.js';
import { AuthService } from '../src/auth/service.js';
import { hashPassword, totpCode, totpStep } from '../src/auth/crypto.js';

// Интеграционный тест на настоящем PostgreSQL (встроенный бинарник, Docker не нужен).
const PORT = 54329;
const dir = mkdtempSync(join(tmpdir(), 'wv-pg-'));
const server = new EmbeddedPostgres({ databaseDir: dir, user: 'postgres', password: 'pw', port: PORT, persistent: false });
let pool: pg.Pool;
let app: ReturnType<typeof buildApp>;
const NOW = new Date();

beforeAll(async () => {
  await server.initialise();
  await server.start();
  await server.createDatabase('wv');
  pool = new pg.Pool({ connectionString: `postgres://postgres:pw@localhost:${PORT}/wv` });
  // Все миграции по порядку: новая попадает в тест сама, список руками не ведём.
  const migrations = resolve(import.meta.dirname, '../../../db/migrations');
  for (const f of readdirSync(migrations).filter((x) => x.endsWith('.sql')).sort()) {
    await pool.query(readFileSync(resolve(migrations, f), 'utf8'));
  }
  const e = (await pool.query(`insert into events(name,status,config) values ('t','live','{}') returning id`)).rows[0].id;
  await pool.query(`insert into rounds(event_id,status) values ($1,'open')`, [e]);
  for (const [i, c] of ['AA', 'BB', 'CC', 'DD', 'EE', 'FF'].entries()) {
    await pool.query(`insert into contestants(event_id,code,country,name,sort_order,photo_key) values ($1,$2,'XX',$2,$3,$2 || '.jpg')`, [e, c, i]);
  }
  // Согласия: AA — имя и фото; BB — имя, затем отзыв фото; CC — имя, фото истекло; остальные — без согласий.
  const cid = async (code: string) => (await pool.query('select id from contestants where code=$1', [code])).rows[0].id;
  const consent = (code: string, purpose: string, granted: boolean, ts: string, expires: string | null = null) =>
    cid(code).then((id) => pool.query(
      `insert into consent_records(contestant_id,purpose,granted,text_version,method,actor,ts,expires_at) values ($1,$2,$3,'v1','form','t',$4,$5)`,
      [id, purpose, granted, ts, expires]));
  await consent('AA', 'name_country', true, '2026-01-01'); await consent('AA', 'photo', true, '2026-01-01');
  await consent('BB', 'name_country', true, '2026-01-01'); await consent('BB', 'photo', true, '2026-01-01'); await consent('BB', 'photo', false, '2026-02-01');
  await consent('CC', 'name_country', true, '2026-01-01'); await consent('CC', 'photo', true, '2026-01-01', '2026-03-01');
  app = buildApp({
    store: new PgBallotStore(pool), verifyChallenge: async () => true, deviceHashSecret: 'test-secret',
    now: () => NOW, checkDb: async () => (await pool.query('select 1')).rowCount === 1,
    event: { events: new PgEventStore(pool), photoBaseUrl: 'https://cdn.example', viewCacheMs: 0 },
  });
}, 120_000);

afterAll(async () => {
  await pool?.end();
  await server.stop();
  rmSync(dir, { recursive: true, force: true });
});

let n = 0;
const vote = (device: string, voteId = `00000000-0000-4000-8000-${String(++n).padStart(12, '0')}`) =>
  app.inject({
    method: 'POST', url: '/api/ballots', headers: { 'x-device-id': device, 'x-turnstile-token': 't' },
    payload: { voteId, sentAt: NOW.toISOString(), picks: ['AA', 'BB', 'CC', 'DD', 'EE'].map((code) => ({ code })) },
  });

describe('POST /api/ballots на PostgreSQL', () => {
  it('ready', async () => expect((await app.inject({ url: '/api/ready' })).statusCode).toBe(200));

  it('GET /api/event: согласия, отзыв и срок действия учитываются', async () => {
    const j = (await app.inject({ url: '/api/event?c=BB' })).json();
    const by = Object.fromEntries(j.contestants.map((c: { code: string }) => [c.code, c]));
    expect(by.AA).toMatchObject({ name: 'AA', photoUrl: 'https://cdn.example/AA.jpg' });
    expect(by.BB).toMatchObject({ name: 'BB', photoUrl: null }); // фото отозвано
    expect(by.CC).toMatchObject({ name: 'CC', photoUrl: null }); // согласие истекло
    expect(by.DD).toMatchObject({ name: null, photoUrl: null }); // согласий нет
    expect(j.preselect).toBe('BB');
    expect(j.window.status).toBe('open');
    expect(j.contestants).toHaveLength(6);
  });

  it('GET /api/event: voted после голоса', async () => {
    expect((await app.inject({ url: '/api/event', headers: { 'x-device-id': 'device-evt-1' } })).json().voted).toBe(false);
    await vote('device-evt-1');
    expect((await app.inject({ url: '/api/event', headers: { 'x-device-id': 'device-evt-1' } })).json().voted).toBe(true);
  });

  it('принимает, повтор — duplicate, другое устройство-дубль — 409', async () => {
    const id = '99999999-9999-4999-8999-999999999999';
    expect((await vote('device-aaaa', id)).statusCode).toBe(201);
    expect((await vote('device-aaaa', id)).statusCode).toBe(200);
    expect((await vote('device-aaaa')).statusCode).toBe(409);
  });

  it('параллельные голоса: все приняты, цепочка в БД цела, баллы записаны', async () => {
    const rs = await Promise.all(Array.from({ length: 30 }, (_, i) => vote(`device-par-${i}`)));
    expect(rs.map((r) => r.statusCode)).toEqual(Array(30).fill(201));

    const rows = (await pool.query(
      `select b.*, (select json_agg(json_build_object('contestantId', p.contestant_id, 'points', p.points) order by p.rank)
                      from ballot_picks p where p.ballot_id = b.id) as picks
         from ballots b order by seq`)).rows;
    expect(rows.length).toBe(32); // 1 + 30 параллельных + 1 из теста voted
    let prev = GENESIS_HASH;
    const chain: ChainedBallot[] = rows.map((r) => {
      const entry = {
        ballot: { voteId: r.vote_id, eventId: r.event_id, roundId: r.round_id, channel: 'venue' as const, source: 'audience' as const,
                  deviceHash: (r.device_hash as Buffer).toString('hex'), picks: r.picks },
        prevHash: (r.prev_hash as Buffer).toString('hex'), hash: (r.hash as Buffer).toString('hex'),
      };
      expect(entry.prevHash).toBe(prev);
      expect(entry.hash).toBe(hashBallot(prev, entry.ballot));
      prev = entry.hash;
      return entry;
    });
    expect(chain.at(-1)!.ballot.picks.map((p) => p.points)).toEqual([12, 10, 8, 7, 6]);
  });

  it('агрегат для табло: боевые считаются, тестовые и карантин — нет', async () => {
    const store = new PgEventStore(pool);
    const view = (await store.getEventView())!;
    const live = await store.getPointCounts(view);
    expect(live.get('AA')!.get(12)).toBe(32); // все боевые бюллетени: AA на первом месте
    expect(live.get('EE')!.get(6)).toBe(32);
    expect(live.has('FF')).toBe(false);
    // репетиционный режим читает только тестовые бюллетени (их в базе нет)
    expect((await store.getPointCounts({ ...view, eventStatus: 'rehearsal' })).size).toBe(0);
    // карантин: ставим флаг на один бюллетень — он выпадает из агрегата, сам журнал не меняется
    const b = (await pool.query('select id, event_id from ballots order by seq limit 1')).rows[0];
    await pool.query(`insert into ballot_flags(ballot_id,event_id,quarantined,reason,actor) values ($1,$2,true,'тест','t')`, [b.id, b.event_id]);
    expect((await store.getPointCounts(view)).get('AA')!.get(12)).toBe(31);
    await pool.query(`insert into ballot_flags(ballot_id,event_id,quarantined,reason,actor) values ($1,$2,false,'снят','t')`, [b.id, b.event_id]);
    expect((await store.getPointCounts(view)).get('AA')!.get(12)).toBe(32);
  });

  it('журнал неизменяем (триггер)', async () => {
    await expect(pool.query(`update ballots set is_test = true`)).rejects.toThrow();
    await expect(pool.query(`delete from ballot_picks`)).rejects.toThrow();
  });

  it('tally по представлению считает баллы', async () => {
    const r = await pool.query(`select * from tally order by 1`);
    expect(r.rowCount).toBeGreaterThan(0);
  });

  describe('пульт: окно, карантин, аудит, цепочка', () => {
    let store: PgEventStore;
    beforeAll(() => { store = new PgEventStore(pool); });
    it('окно: open→close атомарно и с аудитом; повтор невозможен', async () => {
      const v = (await store.getEventView())!;
      expect(v.windowStatus).toBe('open');
      expect(await store.transitionWindow(v, 'open', 't')).toBe(false);
      expect(await store.transitionWindow(v, 'close', 't')).toBe(true);
      expect(await store.transitionWindow(v, 'close', 't')).toBe(false);
      expect(await store.transitionWindow(v, 'open', 't')).toBe(false);
      expect((await store.getEventView())!.windowStatus).toBe('closed');
      expect((await store.listAudit(v.eventId, 10)).map((a) => a.action)).toEqual(['window.close']);
    });

    it('карантин: список, пометка, идемпотентность, неизвестный id, снятие', async () => {
      const v = (await store.getEventView())!;
      const list = await store.listBallots(v, { limit: 5 });
      expect(list).toHaveLength(5);
      expect(list[0]!.seq).toBeGreaterThan(list[1]!.seq);
      expect(list[0]!.picks.map((x) => x.code)).toEqual(['AA', 'BB', 'CC', 'DD', 'EE']);
      expect(list[0]!.device).toMatch(/^[0-9a-f]{8}$/);
      const ids = list.slice(0, 2).map((b) => b.id);
      const before = (await store.getPointCounts(v)).get('AA')!.get(12)!;

      const r1 = await store.setQuarantine(v, { ids, quarantined: true, reason: 'подозрение', actor: 't', approvedBy: 'Анна' });
      expect(r1).toEqual({ changed: 2, notFound: [] });
      expect((await store.getPointCounts(v)).get('AA')!.get(12)).toBe(before - 2);
      expect((await store.getBallotStats(v)).quarantined).toBe(2);
      expect((await store.listBallots(v, { limit: 10, onlyQuarantined: true })).map((b) => b.reason)).toEqual(['подозрение', 'подозрение']);

      expect((await store.setQuarantine(v, { ids, quarantined: true, reason: 'ещё раз', actor: 't' })).changed).toBe(0);
      const ghost = '12345678-1234-4234-8234-123456789012';
      expect((await store.setQuarantine(v, { ids: [ids[0]!, ghost], quarantined: false, reason: 'ошибочно', actor: 't' })))
        .toEqual({ changed: 1, notFound: [ghost] });
      expect((await store.getPointCounts(v)).get('AA')!.get(12)).toBe(before - 1);

      const flags = (await pool.query(`select approved_by from ballot_flags where reason='подозрение' order by id`)).rows;
      expect(flags.map((f) => f.approved_by)).toEqual(['Анна', 'Анна']);
      const audit = (await store.listAudit(v.eventId, 10)).map((a) => a.action);
      expect(audit).toEqual(['quarantine.off', 'quarantine.on', 'window.close']);
      // тестовый режим не видит боевые бюллетени
      expect((await store.setQuarantine({ ...v, eventStatus: 'rehearsal' }, { ids, quarantined: true, reason: 'x y z', actor: 't' })).notFound).toEqual(ids);
    });

    it('выгрузка журнала: все бюллетени по возрастанию seq, с голосами, карантином и хэшем', async () => {
      const v = (await store.getEventView())!;
      const rows = await store.exportBallots(v.eventId);
      expect(rows).toHaveLength(32);
      expect(rows.map((r) => r.seq)).toEqual([...rows.map((r) => r.seq)].sort((a, b) => a - b));
      const first = rows[0]!;
      expect(first.picks.map((p) => p.rank)).toEqual([1, 2, 3, 4, 5]);
      expect(first.deviceHash).toMatch(/^[0-9a-f]{64}$/); // полный HMAC, не исходный deviceId
      expect(first.hash).toMatch(/^[0-9a-f]{64}$/);
      expect(first.voteId).toMatch(/^[0-9a-f-]{36}$/);
      // после разбора карантина в предыдущем тесте остался ровно один помеченный бюллетень
      const q = rows.filter((r) => r.quarantined);
      expect(q).toHaveLength(1);
      expect(q[0]!.quarantineReason).toBe('подозрение');
      expect(await store.exportBallots('12345678-1234-4234-8234-123456789012')).toEqual([]);

      const audit = await store.exportAudit(v.eventId);
      expect(audit.map((a) => a.action)).toEqual(['window.close', 'quarantine.on', 'quarantine.off']); // по возрастанию id
      expect(audit[1]!.payload).toMatchObject({ reason: 'подозрение', approvedBy: 'Анна' });
    });

    it('chain_check: цела; после подмены записи — указывает seq', async () => {
      const v = (await store.getEventView())!;
      const ok = await store.checkChain(v.eventId);
      expect(ok).toMatchObject({ ok: true, brokenAtSeq: null });
      expect(ok.count).toBe(32);
      expect(ok.lastHash).toMatch(/^[0-9a-f]{64}$/);
      const victim = (await pool.query('select seq from ballots order by seq offset 10 limit 1')).rows[0].seq;
      await pool.query('alter table ballots disable trigger ballots_append_only'); // имитация вмешательства владельца БД
      await pool.query(`update ballots set hash = decode(repeat('ab',32),'hex') where seq = $1`, [victim]);
      await pool.query('alter table ballots enable trigger ballots_append_only');
      const bad = await store.checkChain(v.eventId);
      expect(bad.ok).toBe(false);
      expect(bad.brokenAtSeq).toBe(Number(victim));
    });
  });

  describe('вход сотрудников на PostgreSQL', () => {
    const SECRET = 'JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP';
    let auth: AuthService;
    beforeAll(async () => {
      const st = new PgAuthStore(pool);
      await st.createUser({ username: 'anna', passwordHash: await hashPassword('pw-pw-pw'), totpSecret: SECRET, roles: ['director', 'admin'] });
      auth = new AuthService({ store: st, cookieSecure: false });
    });
    const body = () => ({ username: 'Anna ', password: 'pw-pw-pw', code: totpCode(SECRET, totpStep(Date.now())) });

    it('вход, сессия, повтор кода отклонён, выход, аудит виден в журнале события', async () => {
      const r = await auth.login(body(), '10.0.0.1');
      expect(r.ok).toBe(true);
      if (!r.ok) return;
      const cookie = `wv_session=${r.token}`;
      expect((await auth.authenticate(cookie))?.roles).toEqual(['director', 'admin']);
      expect((await auth.login(body(), '10.0.0.1')).ok).toBe(false); // тот же код второй раз
      await auth.logout(cookie);
      expect(await auth.authenticate(cookie)).toBeNull();
      const v = (await new PgEventStore(pool).getEventView())!;
      const actions = (await new PgEventStore(pool).listAudit(v.eventId, 50)).map((a) => a.action);
      expect(actions).toEqual(expect.arrayContaining(['auth.login', 'auth.login_failed', 'auth.logout']));
    });

    it('в базе нет токена в открытом виде; роли ограничены списком', async () => {
      const raw = (await pool.query('select encode(token_hash, $1) h from staff_sessions', ['hex'])).rows[0].h as string;
      expect(raw).toHaveLength(64);
      await expect(pool.query(`insert into staff_users(username,password_hash,totp_secret,roles) values ('bob','x','y','{root}')`)).rejects.toThrow();
      await expect(pool.query(`insert into staff_users(username,password_hash,totp_secret,roles) values ('Bob','x','y','{admin}')`)).rejects.toThrow();
    });
  });

  describe('админка участников на PostgreSQL', () => {
    let admin: PgAdminStore;
    let eventId: string;
    beforeAll(async () => { admin = new PgAdminStore(pool); eventId = (await new PgEventStore(pool).getEventView())!.eventId; });
    const item = (code: string, order: number) => ({ code, country: 'UA', name: `N-${code}`, order, birthDate: null, photoKey: null, flag: null, active: true });

    it('создание атомарно: при занятом коде не создаётся ни один', async () => {
      const before = (await admin.listContestants(eventId)).length;
      expect(await admin.createContestants(eventId, [item('ZZ1', 90), item('AA', 91)], 'adm')).toEqual({ ok: false, taken: ['AA'] });
      expect((await admin.listContestants(eventId)).length).toBe(before);
      const r = await admin.createContestants(eventId, [item('ZZ1', 90), item('ZZ2', 91)], 'adm');
      expect(r.ok).toBe(true);
      if (r.ok) expect(r.created.map((c) => c.code)).toEqual(['ZZ1', 'ZZ2']);
    });

    it('дата рождения доходит до БД и обратно строкой ГГГГ-ММ-ДД; нелепая дата отвергается схемой', async () => {
      const r = await admin.createContestants(eventId, [{ ...item('ZZ3', 92), birthDate: '2012-04-25' }], 'adm');
      expect(r.ok && r.created[0]!.birthDate).toBe('2012-04-25');
      const id = r.ok ? r.created[0]!.id : '';
      const u = await admin.updateContestant(eventId, id, { birthDate: null }, 'adm');
      expect(u.ok && u.contestant.birthDate).toBe(null);
      await expect(pool.query(`update contestants set birth_date = date '1200-01-01' where id = $1`, [id])).rejects.toThrow();
    });

    it('правка, занятый код, чужое событие; аудит', async () => {
      const list = await admin.listContestants(eventId);
      const zz = list.find((c) => c.code === 'ZZ1')!;
      const u = await admin.updateContestant(eventId, zz.id, { name: 'Новое', order: 7, active: false }, 'adm');
      expect(u.ok && u.contestant).toMatchObject({ name: 'Новое', order: 7, active: false });
      expect(await admin.updateContestant(eventId, zz.id, { code: 'AA' }, 'adm')).toEqual({ ok: false, reason: 'code_taken' });
      expect(await admin.updateContestant('00000000-0000-4000-8000-000000000000', zz.id, { name: 'x' }, 'adm')).toEqual({ ok: false, reason: 'not_found' });
      const actions = (await new PgEventStore(pool).listAudit(eventId, 50)).map((a) => a.action);
      expect(actions).toEqual(expect.arrayContaining(['contestant.create', 'contestant.update']));
    });

    it('согласия: выдача, отзыв, срок; действующее состояние видно в списке и в публичном событии', async () => {
      const zz = (await admin.listContestants(eventId)).find((c) => c.code === 'ZZ2')!;
      expect(zz.consents).toEqual({ name_country: false, photo: false, media: false, archive: false });
      const c = (granted: boolean, expiresAt: Date | null = null) => ({ purpose: 'name_country' as const, granted, textVersion: 'v1', method: 'форма', proofRef: null, expiresAt });
      expect(await admin.addConsent(eventId, zz.id, c(true), 'adm')).toBe(true);
      expect((await admin.listContestants(eventId)).find((x) => x.id === zz.id)!.consents.name_country).toBe(true);
      const shown = async () => (await new PgEventStore(pool).getEventView())!.contestants.find((x) => x.code === 'ZZ2')!.nameConsent;
      expect(await shown()).toBe(true);
      await admin.addConsent(eventId, zz.id, c(false), 'adm');
      expect(await shown()).toBe(false); // отзыв действует сразу
      await admin.addConsent(eventId, zz.id, c(true, new Date(Date.now() - 1000)), 'adm'); // срок уже истёк
      expect(await shown()).toBe(false);
      const log = (await admin.listConsents(eventId, zz.id))!;
      expect(log.map((x) => x.granted)).toEqual([true, false, true]); // новые первыми, ничего не стёрто
      expect(await admin.listConsents('00000000-0000-4000-8000-000000000000', zz.id)).toBeNull();
      expect(await admin.addConsent('00000000-0000-4000-8000-000000000000', zz.id, c(true), 'adm')).toBe(false);
    });

    it('удаление по запросу (CN-09): имя → код, дата рождения и фото стёрты; код и журнал согласий целы', async () => {
      const r = await admin.createContestants(eventId, [{ ...item('ZZ4', 93), birthDate: '2012-04-25', photoKey: 'ua.jpg' }], 'adm');
      const zz = r.ok ? r.created[0]! : null;
      expect(zz).not.toBeNull();
      const before = (await admin.listConsents(eventId, zz!.id))!.length;
      const erased = await admin.eraseContestant(eventId, zz!.id, 'adm');
      expect(erased).toEqual({ ok: true, photoKey: 'ua.jpg' });
      const row = (await admin.listContestants(eventId)).find((x) => x.id === zz!.id)!;
      expect(row).toMatchObject({ code: 'ZZ4', name: 'ZZ4', birthDate: null, photoKey: null, active: true });
      expect((await admin.listConsents(eventId, zz!.id))!.length).toBe(before); // журнал согласий — не персональные данные, не стирается
      expect(await admin.eraseContestant('00000000-0000-4000-8000-000000000000', zz!.id, 'adm')).toEqual({ ok: false, reason: 'not_found' });
      const actions = (await new PgEventStore(pool).listAudit(eventId, 50)).map((a) => a.action);
      expect(actions).toEqual(expect.arrayContaining(['contestant.erase']));
    });

    it('журнал действий не хранит имя, дату рождения и фото: только названия изменённых полей (CN-09)', async () => {
      const r = await admin.createContestants(eventId, [item('ZZ5', 94)], 'adm');
      const id = r.ok ? r.created[0]!.id : '';
      await admin.updateContestant(eventId, id, { name: 'Секретное Имя', birthDate: '2013-07-19', photoKey: 'secret.jpg', order: 95 }, 'adm');
      const audit = await new PgEventStore(pool).listAudit(eventId, 50);
      const entry = audit.find((a) => a.action === 'contestant.update' && a.payload.id === id)!;
      expect(entry.payload).toEqual({ id, changes: { order: 95 }, personal: ['name', 'birthDate', 'photoKey'] });
      expect(JSON.stringify(audit)).not.toMatch(/Секретное Имя|2013-07-19|secret\.jpg/);
    });
  });

  describe('события и конфигурация на PostgreSQL', () => {
    let admin: PgAdminStore;
    let id: string;
    const cfg = (extra: Record<string, unknown> = {}) => ({ ...defaultConfig(), ...extra });
    beforeAll(() => { admin = new PgAdminStore(pool); });

    it('создание: черновик, версия 1, раунд окна, аудит', async () => {
      const ev = await admin.createEvent('Второе шоу', cfg(), 'adm');
      id = ev.id;
      expect(ev).toMatchObject({ name: 'Второе шоу', status: 'draft', configVersion: 1, windowStatus: 'not_open', activeContestants: 0, liveBallots: 0, otherActive: true });
      expect((await admin.listVersions(id))!.map((v) => v.version)).toEqual([1]);
      expect((await admin.listEvents()).some((e) => e.id === id)).toBe(true);
      expect(await admin.workingEventId()).toBe(id); // самое новое из неархивных
    });

    it('считает боевые бюллетени и участников по событию', async () => {
      const first = (await admin.listEvents()).find((e) => e.id !== id)!;
      expect((await admin.getEvent(first.id))!.liveBallots).toBeGreaterThan(30);
      expect((await admin.getEvent(id))!.liveBallots).toBe(0);
    });

    it('сохранение: версия, draft → configured, конфликт версии, отказ охранника', async () => {
      const ok = await admin.saveConfig(id, cfg({ voting: { graceSec: 9, windowCloseAt: null } }), 1, 'adm', () => null);
      expect(ok).toEqual({ ok: true, version: 2, status: 'configured' });
      expect(await admin.saveConfig(id, cfg(), 1, 'adm', () => null)).toEqual({ ok: false, reason: 'version_conflict', currentVersion: 2 });
      const denied = await admin.saveConfig(id, cfg(), 2, 'adm', () => ({ code: 'window_open', message: 'нельзя' }));
      expect(denied).toEqual({ ok: false, reason: 'guard', code: 'window_open', message: 'нельзя' });
      expect((await admin.getEvent(id))!.configVersion).toBe(2);
      expect((await admin.getEvent(id))!.config.voting.graceSec).toBe(9);
      const vs = await admin.listVersions(id);
      expect(vs!.map((v) => v.version)).toEqual([2, 1]);
      expect(vs![1]!.config.voting.graceSec).toBe(5);
      expect(await admin.saveConfig('00000000-0000-4000-8000-000000000000', cfg(), 1, 'adm', () => null)).toEqual({ ok: false, reason: 'not_found' });
    });

    it('параллельные сохранения с одной версии: выигрывает ровно одно', async () => {
      const rs = await Promise.all([1, 2, 3, 4].map((n) => admin.saveConfig(id, cfg({ voting: { graceSec: n, windowCloseAt: null } }), 2, `u${n}`, () => null)));
      expect(rs.filter((r) => r.ok)).toHaveLength(1);
      expect(rs.filter((r) => !r.ok && r.reason === 'version_conflict')).toHaveLength(3);
      expect((await admin.getEvent(id))!.configVersion).toBe(3);
    });

    it('смена статуса: условная; в бой после закрытого репетиционного окна заводится новый раунд', async () => {
      expect(await admin.setStatus(id, 'rehearsal', 'live', 'adm', false)).toBe(false); // сейчас configured, не rehearsal
      expect(await admin.setStatus(id, 'configured', 'rehearsal', 'adm', false)).toBe(true);
      expect(await admin.setStatus(id, 'configured', 'rehearsal', 'adm', false)).toBe(false); // повтор: статус уже другой

      await pool.query(`update rounds set status='closed', closes_at=now() where event_id=$1`, [id]); // репетицию открыли и закрыли
      expect((await admin.getEvent(id))!.windowStatus).toBe('closed');
      expect(await admin.setStatus(id, 'rehearsal', 'live', 'adm', true)).toBe(true);

      const rounds = (await pool.query(`select kind, status from rounds where event_id=$1 order by kind`, [id])).rows;
      expect(rounds).toEqual([{ kind: 'general', status: 'not_open' }, { kind: 'rehearsal', status: 'closed' }]);
      expect((await admin.getEvent(id))!.windowStatus).toBe('not_open'); // событие видит только боевой раунд
      const pub = await new PgEventStore(pool).getEventView();
      expect(pub).toMatchObject({ eventId: id, eventStatus: 'live', windowStatus: 'not_open' });

      const actions = (await new PgEventStore(pool).listAudit(id, 50)).map((a) => a.action);
      expect(actions).toEqual(expect.arrayContaining(['event.create', 'config.save', 'event.status']));
    });

    it('завершение и архив; рабочее событие снова первое', async () => {
      expect(await admin.setStatus(id, 'live', 'finished', 'adm', false)).toBe(true);
      expect(await admin.setStatus(id, 'finished', 'archived', 'adm', false)).toBe(true);
      expect((await admin.getEvent(id))!.status).toBe('archived');
      expect(await admin.workingEventId()).not.toBe(id);
      expect(await admin.renameEvent(id, 'Архивное', 'adm')).toBe(true);
    });
  });

  it('счётчик проголосовавших: растёт на единицу, повтор не считается, сходится с журналом', async () => {
    const stored = async () => Number((await pool.query(
      `select votes from ballot_counters where round_id=(select id from rounds limit 1) and not is_test`)).rows[0].votes);
    const journal = async () => Number((await pool.query(
      `select count(*) from ballots where source='audience' and not is_test`)).rows[0].count);

    expect(await stored()).toBe(await journal()); // 32 после предыдущих тестов

    const before = await stored();
    const id = '88888888-8888-4888-8888-888888888888';
    const first = await vote('device-cnt-1', id);
    expect(first.json().votedCount).toBe(before + 1);

    // Повтор с тем же voteId отдаёт тот же счёт и не увеличивает его.
    const again = await vote('device-cnt-1', id);
    expect(again.statusCode).toBe(200);
    expect(again.json().votedCount).toBe(before + 1);

    // Отклонённый бюллетень (устройство уже голосовало) счётчик не трогает.
    expect((await vote('device-cnt-1')).statusCode).toBe(409);

    expect(await stored()).toBe(before + 1);
    expect(await stored()).toBe(await journal());
  });
});
