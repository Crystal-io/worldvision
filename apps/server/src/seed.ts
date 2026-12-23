// Тестовое событие с участниками: pnpm --filter @worldvision/server seed [--contestants=50] [--name=...] [--window=open]
// Для репетиции и демонстрации (S-15). Боевое событие создаётся в пульте, а не этим скриптом.
import pg from 'pg';
import { databaseUrl } from './config.js';

const arg = (k: string, def?: string) =>
  process.argv.slice(2).find((a) => a.startsWith(`--${k}=`))?.split('=').slice(1).join('=') ?? def;

const count = Number(arg('contestants', '50'));
const name = arg('name', 'WorldVision — репетиция');
const windowOpen = arg('window', 'not_open') === 'open';
const force = process.argv.includes('--force');
if (!Number.isInteger(count) || count < 1 || count > 100) {
  console.error('--contestants: целое от 1 до 100 (D-07)');
  process.exit(1);
}

/** Участники: страна ISO 3166-1 alpha-2, имя, флаг. Выдуманные дети для репетиции. */
const PEOPLE: [string, string, string][] = [
  ['AL', 'Ардит', '🇦🇱'], ['AM', 'Ани', '🇦🇲'], ['AT', 'Лена', '🇦🇹'], ['AU', 'Хлоя', '🇦🇺'], ['AZ', 'Лейла', '🇦🇿'],
  ['BE', 'Лотте', '🇧🇪'], ['BG', 'Мартин', '🇧🇬'], ['BY', 'Алеся', '🇧🇾'], ['CH', 'Ноэми', '🇨🇭'], ['CY', 'Андреас', '🇨🇾'],
  ['CZ', 'Тереза', '🇨🇿'], ['DE', 'Лиза', '🇩🇪'], ['DK', 'Фрея', '🇩🇰'], ['EE', 'Кристьян', '🇪🇪'], ['ES', 'Лука', '🇪🇸'],
  ['FI', 'Аино', '🇫🇮'], ['FR', 'Зоя', '🇫🇷'], ['GB', 'Оливер', '🇬🇧'], ['GE', 'Нико', '🇬🇪'], ['GR', 'Элени', '🇬🇷'],
  ['HR', 'Ива', '🇭🇷'], ['HU', 'Бенце', '🇭🇺'], ['IE', 'Шона', '🇮🇪'], ['IL', 'Ноа', '🇮🇱'], ['IS', 'Бирта', '🇮🇸'],
  ['IT', 'Джулия', '🇮🇹'], ['KZ', 'Айдана', '🇰🇿'], ['LT', 'Урте', '🇱🇹'], ['LU', 'Эмиль', '🇱🇺'], ['LV', 'Анете', '🇱🇻'],
  ['MD', 'Дойна', '🇲🇩'], ['ME', 'Милош', '🇲🇪'], ['MK', 'Ана', '🇲🇰'], ['MT', 'Джулия М.', '🇲🇹'], ['NL', 'Сем', '🇳🇱'],
  ['NO', 'Ингрид', '🇳🇴'], ['PL', 'Ян', '🇵🇱'], ['PT', 'Матеуш', '🇵🇹'], ['RO', 'Андрея', '🇷🇴'], ['RS', 'Мина', '🇷🇸'],
  ['SE', 'Эльза', '🇸🇪'], ['SI', 'Ния', '🇸🇮'], ['SK', 'Эма', '🇸🇰'], ['SM', 'Лоренцо', '🇸🇲'], ['UA', 'Соня', '🇺🇦'],
  ['SX', 'Майя', '🏳️'], ['QA', 'Амина', '🇶🇦'], ['SG', 'Вэй', '🇸🇬'], ['BR', 'Луна', '🇧🇷'], ['JP', 'Юи', '🇯🇵'],
];
if (count > PEOPLE.length) { console.error(`Участников в списке только ${PEOPLE.length}`); process.exit(1); }

const config = {
  scoring: { scale: [12, 10, 8, 7, 6], picksPerBallot: 5, allowPartial: false },
  voting: { graceSec: 5 },
  display: { qrShowVoted: true, topN: 10 },
  features: { equalize: false, showVotedCount: true },
  equalize: { strategy: 'converge_to_max', finaleDurationSec: 20, banner: { ru: 'Все вместе!', en: 'All together!' } },
  quarantine: { requireApprover: false },
  locales: ['ru', 'en'],
  texts: {
    ru: { privacyUrl: 'https://example.org/privacy', rulesUrl: 'https://example.org/rules' },
    en: { privacyUrl: 'https://example.org/privacy', rulesUrl: 'https://example.org/rules' },
  },
};

const pool = new pg.Pool({ connectionString: databaseUrl() });
const c = await pool.connect();
try {
  const busy = await c.query(`select name, status from events where status in ('rehearsal','live')`);
  if (busy.rowCount && !force) {
    console.error(`Уже есть событие в работе: «${busy.rows[0].name}» (${busy.rows[0].status}).`);
    console.error('Активным может быть только одно. Завершите его в пульте или запустите с --force.');
    process.exit(1);
  }
  await c.query('begin');
  if (force && busy.rowCount) await c.query(`update events set status='archived' where status in ('rehearsal','live')`);

  const ev = (await c.query(
    `insert into events(name, status, config, config_version) values ($1,'rehearsal',$2,1) returning id`, [name, config])).rows[0].id;
  await c.query(`insert into event_config_versions(event_id, version, config, actor) values ($1,1,$2,'seed')`, [ev, config]);
  await c.query(`insert into rounds(event_id, kind, status, opens_at) values ($1,'general',$2,$3)`,
    [ev, windowOpen ? 'open' : 'not_open', windowOpen ? new Date() : null]);

  for (const [i, [country, person, flag]] of PEOPLE.slice(0, count).entries()) {
    const id = (await c.query(
      `insert into contestants(event_id, code, country, name, sort_order, flag) values ($1,$2,$3,$4,$5,$6) returning id`,
      [ev, country, country, person, i + 1, flag])).rows[0].id;
    // Согласия родителей: имя со страной и фото. Способ подтверждения обязателен (CN-04).
    for (const purpose of ['name_country', 'photo'] as const) {
      await c.query(
        `insert into consent_records(contestant_id, purpose, granted, text_version, method, actor)
         values ($1,$2,true,'v1','seed: тестовые данные репетиции','seed')`, [id, purpose]);
    }
  }
  await c.query(`insert into audit_log(event_id, actor, action, payload) values ($1,'seed','event.seed',$2)`,
    [ev, { contestants: count, window: windowOpen ? 'open' : 'not_open' }]);
  await c.query('commit');

  console.log(`Событие «${name}» создано в статусе rehearsal`);
  console.log(`  id:         ${ev}`);
  console.log(`  участников: ${count}, у всех согласия name_country и photo`);
  console.log(`  окно:       ${windowOpen ? 'открыто' : 'не открывалось — откройте в пульте'}`);
  console.log('\nЭто тестовые данные: бюллетени такого события помечаются is_test и в боевой подсчёт не идут.');
} catch (e) {
  await c.query('rollback').catch(() => {});
  throw e;
} finally {
  c.release();
  await pool.end();
}
