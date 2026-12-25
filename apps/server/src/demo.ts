// Демо-запуск без Docker: встроенный PostgreSQL + тестовое событие + сервер на :3000.
// Только для разработки. Проверка Turnstile отключена (токен не нужен), данные живут до остановки процесса.
import { cpSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import EmbeddedPostgres from 'embedded-postgres';
import pg from 'pg';
import { buildApp } from './app.js';
import { PgBallotStore } from './ballots/pg-store.js';
import { PgEventStore } from './event/pg-store.js';
import { AuthService } from './auth/service.js';
import { PgAuthStore } from './auth/pg-store.js';
import { hashPassword, totpCode, totpStep } from './auth/crypto.js';
import { PgAdminStore } from './admin/pg-store.js';
import { StreamHub } from './stream/hub.js';
import { createLimits } from './rate-limit.js';

const PG_PORT = 54330;
const dir = mkdtempSync(join(tmpdir(), 'wv-demo-'));

/**
 * Статика: своя папка из STATIC_DIR или собранные apps/<имя>/dist, сложенные во временную папку
 * под именами, которые ждёт сервер (voter, board, admin). Без сборок остаётся только API.
 */
function demoStatic(): string | undefined {
  if (process.env.STATIC_DIR) return process.env.STATIC_DIR;
  const apps = [['voter', 'voter'], ['scoreboard', 'board'], ['control', 'admin']] as const;
  const from = (a: string) => resolve(import.meta.dirname, '../../..', 'apps', a, 'dist');
  if (!apps.every(([a]) => existsSync(from(a)))) return undefined;
  // Не внутрь dir: там база, а initdb требует пустой каталог.
  const out = mkdtempSync(join(tmpdir(), 'wv-demo-static-'));
  for (const [a, as] of apps) cpSync(from(a), join(out, as), { recursive: true });
  return out;
}
const staticDir = demoStatic();
// Зритель живёт там же, где сервер, если статику отдаёт он сам; иначе это dev-сервер Vite.
const PUBLIC = process.env.DEMO_PUBLIC_URL ?? (staticDir ? 'http://localhost:3000' : 'http://localhost:5173');
const server = new EmbeddedPostgres({ databaseDir: dir, user: 'postgres', password: 'pw', port: PG_PORT, persistent: false,
  // Иначе на русской Windows база создаётся в WIN1251 и не принимает эмодзи флагов.
  initdbFlags: ['--encoding=UTF8', '--locale=C'] });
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
  // STATIC_DIR=... pnpm demo:server — своя папка со сборками; иначе берутся собранные apps/*/dist
  ...(staticDir ? { staticDir } : {}),
});
await app.listen({ port: 3000, host: '127.0.0.1' });

const where = staticDir
  ? ['Зритель:  http://localhost:3000/', 'Табло:    http://localhost:3000/board/', 'Пульт:    http://localhost:3000/admin/']
  : ['Фронтенды не собраны: `pnpm demo` соберёт их и откроет на :3000. Сейчас доступен только API.'];
console.log(['', 'DEMO READY', ...where, '', 'Вход в пульт: demo / demo-password / код ниже (меняется раз в 30 с)'].join('\n'));
// Код входа печатается прямо здесь: заводить приложение-аутентификатор ради демо не нужно.
const showCode = () => console.log(`Код входа: ${totpCode(DEMO_TOTP, totpStep(Date.now()))}`);
showCode();
const codeTimer = setInterval(showCode, 30_000);
codeTimer.unref?.();

const stop = async () => {
  await app.close();
  await pool.end();
  await server.stop();
  rmSync(dir, { recursive: true, force: true });
  if (staticDir && !process.env.STATIC_DIR) rmSync(staticDir, { recursive: true, force: true });
  process.exit(0);
};
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
