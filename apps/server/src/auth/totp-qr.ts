// QR для приложения-аутентификатора: pnpm --filter @worldvision/server totp:qr [логин ...]
// Секреты берутся из базы и попадают только в файлы на вашей машине. Отсканировали — удалите папку.
import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import pg from 'pg';
import { qrSvg } from '@worldvision/qr';
import { databaseUrl } from '../config.js';
import { otpauthUri } from './crypto.js';

const wanted = process.argv.slice(2).filter((a) => !a.startsWith('-'));
const outDir = resolve(process.cwd(), '../../totp-qr');

const pool = new pg.Pool({ connectionString: databaseUrl() });
try {
  const r = await pool.query<{ username: string; totp_secret: string; roles: string[] }>(
    wanted.length
      ? 'select username, totp_secret, roles from staff_users where username = any($1) order by username'
      : 'select username, totp_secret, roles from staff_users where active order by username',
    wanted.length ? [wanted] : [],
  );
  if (r.rowCount === 0) {
    console.error(wanted.length ? `Не найдены: ${wanted.join(', ')}` : 'Активных сотрудников нет');
    process.exit(1);
  }
  mkdirSync(outDir, { recursive: true });
  for (const u of r.rows) {
    // Коррекция M и тихая зона — как у зрительского QR: экран телефона читает такой код с запасом.
    const svg = qrSvg(otpauthUri(u.username, u.totp_secret), { title: `WorldVision · ${u.username}` });
    const file = resolve(outDir, `${u.username}.svg`);
    writeFileSync(file, svg, 'utf8');
    console.log(`${u.username.padEnd(12)} ${u.roles.join(', ').padEnd(26)} ${file}`);
  }
  console.log(`\nГотово: ${r.rowCount}. Откройте файл в браузере и отсканируйте приложением-аутентификатором.`);
  console.log('В файле зашит секрет входа — после сканирования удалите папку totp-qr целиком.');
} finally {
  await pool.end();
}
