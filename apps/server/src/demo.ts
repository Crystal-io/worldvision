// Демо-запуск без Docker: встроенный PostgreSQL + тестовое событие + сервер на :3000.
// Только для разработки. Проверка Turnstile отключена (токен не нужен), данные живут до остановки процесса.
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import EmbeddedPostgres from 'embedded-postgres';
import pg from 'pg';
import { buildApp } from './app.js';
import { PgBallotStore } from './ballots/pg-store.js';
import { PgEventStore } from './event/pg-store.js';
import { AuthService } from './auth/service.js';
import { PgAuthStore } from './auth/pg-store.js';
import { hashPassword } from './auth/crypto.js';
import { PgAdminStore } from './admin/pg-store.js';
import { StreamHub } from './stream/hub.js';
import { createLimits } from './rate-limit.js';

const PG_PORT = 54330;
const PUBLIC = process.env.DEMO_PUBLIC_URL ?? 'http://localhost:5173';
const dir = mkdtempSync(join(tmpdir(), 'wv-demo-'));
const server = new EmbeddedPostgres({ databaseDir: dir, user: 'postgres', password: 'pw', port: PG_PORT, persistent: false });
await server.initialise();
await server.start();
await server.createDatabase('wv');
const pool = new pg.Pool({ connectionString: `postgres://postgres:pw@localhost:${PG_PORT}/wv` });
for (const f of readdirSync(resolve(import.meta.dirname, '../../../db/migrations')).filter((x) => x.endsWith('.sql')).sort()) {
  await pool.query(readFileSync(resolve(import.meta.dirname, '../../../db/migrations', f), 'utf8'));
}

const config = {
  scoring: { scale: [12, 10, 8, 7, 6, 5, 4, 3, 2, 1], picksPerBallot: 5, allowPartial: false },
  voting: { graceSec: 5 },
  display: { qrShowVoted: true },
  // DEMO_EQUALIZE=1 включает режим «Все вместе» (финал с пульта)
  features: { equalize: process.env.DEMO_EQUALIZE === '1' },
  equalize: { strategy: 'converge_to_max', finaleDurationSec: 8, banner: { ru: 'Все вместе!' } },
  locales: ['ru', 'en'],
  texts: { ru: { privacyUrl: 'https://example.org/privacy' }, en: { privacyUrl: 'https://example.org/privacy' } },
};
// DEMO_EMPTY=1 — база без событий: всё создаётся из админки
if (process.env.DEMO_EMPTY !== '1') {
  const ev = (await pool.query(`insert into events(name,status,config) values ('WorldVision Demo','live',$1) returning id`, [config])).rows[0].id;
  // DEMO_WINDOW=not_open — окно ещё не открывалось (можно пробовать админку участников)
  const startOpen = process.env.DEMO_WINDOW !== 'not_open';
  await pool.query(`insert into rounds(event_id,status,opens_at) values ($1,$2,$3)`, [ev, startOpen ? 'open' : 'not_open', startOpen ? new Date() : null]);
  const people: [string, string, string][] = [
    ['AM', 'AM', 'Ани'], ['BG', 'BG', 'Мартин'], ['DE', 'DE', 'Лиза'], ['ES', 'ES', 'Лука'], ['FR', 'FR', 'Зоя'], ['GE', 'GE', 'Нико'],
    ['IT', 'IT', 'Джулия'], ['KZ', 'KZ', 'Айдана'], ['PL', 'PL', 'Ян'], ['UA', 'UA', 'Соня'], ['GB', 'GB', 'Оливер'], ['SE', 'SE', 'Эльза'],
  ];
  for (const [i, [code, country, name]] of people.entries()) {
    const id = (await pool.query(
      `insert into contestants(event_id,code,country,name,sort_order) values ($1,$2,$3,$4,$5) returning id`, [ev, code, country, name, i + 1])).rows[0].id;
    if (i % 4 !== 3) { // каждый четвёртый — без согласия: покажется как «Участник XX»
      await pool.query(
        `insert into consent_records(contestant_id,purpose,granted,text_version,method,actor) values ($1,'name_country',true,'v1','demo','demo')`, [id]);
    }
  }
}

// Демо-сотрудник: пароль и TOTP-секрет фиксированы, чтобы вход можно было повторять (только для разработки!).
const DEMO_TOTP = 'JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP';
const authStore = new PgAuthStore(pool);
await authStore.createUser({ username: 'demo', passwordHash: await hashPassword('demo-password'), totpSecret: DEMO_TOTP, roles: ['director', 'admin', 'auditor'] });
const auth = new AuthService({ store: authStore, cookieSecure: false });

const events = new PgEventStore(pool);
const app = buildApp({
  store: new PgBallotStore(pool),
  verifyChallenge: async () => true,
  deviceHashSecret: 'demo-secret-demo',
  // Нагрузочный прогон идёт с одного адреса, поэтому лимиты поднимаются переменными (tools/load).
  limits: createLimits({
    perIpPerMin: Number(process.env.DEMO_LIMIT_PER_IP_PER_MIN ?? 120),
    perDevicePerMin: Number(process.env.DEMO_LIMIT_PER_DEVICE_PER_MIN ?? 30),
  }),
  checkDb: async () => true,
  event: { events, viewCacheMs: 500 },
  stream: new StreamHub({ events, publicUrl: PUBLIC }),
  control: { events, publicUrl: PUBLIC },
  admin: new PgAdminStore(pool),
  auth,
  // STATIC_DIR=... pnpm demo:server — проверить сборку целиком, как в проде: / , /board/ , /admin/
  ...(process.env.STATIC_DIR ? { staticDir: process.env.STATIC_DIR } : {}),
});
await app.listen({ port: 3000, host: '127.0.0.1' });
console.log('DEMO READY: API http://localhost:3000/api/event; вход в пульт: demo / demo-password / код TOTP из секрета JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP');

const stop = async () => { await app.close(); await pool.end(); await server.stop(); rmSync(dir, { recursive: true, force: true }); process.exit(0); };
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
