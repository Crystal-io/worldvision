// Создание сотрудника пульта: pnpm --filter @worldvision/server user:create <логин> <роли через запятую> [--reset]
// Пароль генерируется и печатается один раз; TOTP-секрет — в виде otpauth-ссылки для приложения-аутентификатора.
import { randomBytes } from 'node:crypto';
import pg from 'pg';
import { loadConfig } from '../config.js';
import { PgAuthStore } from './pg-store.js';
import { hashPassword, newTotpSecret, otpauthUri } from './crypto.js';
import { ROLES, type Role } from './types.js';

const [username, rolesArg, flag] = process.argv.slice(2);
const roles = (rolesArg ?? '').split(',').map((r) => r.trim()).filter(Boolean) as Role[];
if (!username || !/^[a-z0-9._-]{3,40}$/.test(username) || roles.length === 0 || !roles.every((r) => ROLES.includes(r))) {
  console.error(`Использование: user:create <логин a-z0-9._- (3–40)> <роли: ${ROLES.join(',')}> [--reset]`);
  process.exit(1);
}
const password = randomBytes(12).toString('base64url');
const secret = newTotpSecret();
const pool = new pg.Pool({ connectionString: loadConfig().databaseUrl });
try {
  if (flag === '--reset') {
    const r = await pool.query(
      `update staff_users set password_hash=$2, totp_secret=$3, totp_last_step=0, roles=$4, active=true where username=$1`,
      [username, await hashPassword(password), secret, roles]);
    if (r.rowCount === 0) throw new Error('Пользователь не найден');
    await pool.query(`update staff_sessions set revoked_at = now() where user_id = (select id from staff_users where username=$1) and revoked_at is null`, [username]);
  } else {
    await new PgAuthStore(pool).createUser({ username, passwordHash: await hashPassword(password), totpSecret: secret, roles });
  }
  console.log(`Логин:  ${username}\nРоли:   ${roles.join(', ')}\nПароль: ${password}   (показан один раз)\nTOTP:   ${otpauthUri(username, secret)}`);
} finally {
  await pool.end();
}
