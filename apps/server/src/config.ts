export interface AppConfig {
  port: number;
  databaseUrl: string;
  deviceHashSecret: string;
  turnstileSecret: string;
  perIpPerMin: number;
  perDevicePerMin: number;
  /** Cookie сессии с флагом Secure; false — только для локальной разработки по http. */
  cookieSecure: boolean;
  /** Адрес приложения зрителя, зашитый в QR (постоянный, без данных события). */
  publicUrl: string;
  trustCloudflare: boolean;
  /** Адреса своих прокси (IP, подсети, `loopback`, `uniquelocal`): от них принимается X-Forwarded-For. */
  trustProxy?: string;
  photoBaseUrl?: string;
  /** Каталог для загруженных фотографий участников; пусто — загрузка выключена (фото из внешнего CDN). */
  photoDir?: string;
  /** Каталог со сборками фронтендов; пусто — статику отдаёт не сервер (разработка, отдельный CDN). */
  staticDir?: string;
}

function positiveInt(v: string | undefined, def: number): number {
  if (v === undefined || v === '') return def;
  const n = Number(v);
  if (!Number.isInteger(n) || n < 1) throw new Error(`Ожидалось положительное целое, получено: ${v}`);
  return n;
}

function publicUrl(v: string | undefined): string {
  const u = (v || 'http://localhost:5173').trim();
  let parsed: URL;
  try { parsed = new URL(u); } catch { throw new Error(`PUBLIC_URL: неверный адрес ${u}`); }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') throw new Error('PUBLIC_URL: нужен http(s)');
  if (parsed.search || parsed.hash) throw new Error('PUBLIC_URL не должен содержать параметры: QR постоянный (BR-14)');
  return u.replace(/\/+$/, '');
}

/**
 * Только строка подключения: накатчику миграций и созданию сотрудников секреты приложения
 * (DEVICE_HASH_SECRET, TURNSTILE_SECRET) не нужны, и требовать их — лишний повод для отказа.
 */
export function databaseUrl(env: NodeJS.ProcessEnv = process.env): string {
  const url = env.DATABASE_URL;
  if (!url) throw new Error('DATABASE_URL не задан (см. .env.example)');
  return url;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const databaseUrl = env.DATABASE_URL;
  if (!databaseUrl) throw new Error('DATABASE_URL не задан (см. .env.example)');
  const deviceHashSecret = env.DEVICE_HASH_SECRET ?? '';
  if (deviceHashSecret.length < 8) throw new Error('DEVICE_HASH_SECRET не задан или слишком короткий');
  const turnstileSecret = env.TURNSTILE_SECRET ?? '';
  if (!turnstileSecret) throw new Error('TURNSTILE_SECRET не задан (для разработки см. .env.example)');
  return { port: Number(env.PORT ?? 3000), databaseUrl, deviceHashSecret, turnstileSecret,
    perIpPerMin: positiveInt(env.LIMIT_PER_IP_PER_MIN, 10),
    perDevicePerMin: positiveInt(env.LIMIT_PER_DEVICE_PER_MIN, 6),
    trustCloudflare: env.TRUST_CLOUDFLARE === 'true',
    trustProxy: env.TRUST_PROXY || undefined,
    publicUrl: publicUrl(env.PUBLIC_URL),
    cookieSecure: env.COOKIE_SECURE !== 'false',
    // Загруженные фото сервер отдаёт сам по /photos/, поэтому при своём каталоге база по умолчанию его же.
    photoBaseUrl: env.PHOTO_BASE_URL || (env.PHOTO_DIR ? '/photos' : undefined),
    photoDir: env.PHOTO_DIR || undefined,
    staticDir: env.STATIC_DIR || undefined,
  };
}
