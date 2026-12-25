import pg from 'pg';
import { buildApp } from './app.js';
import { loadConfig } from './config.js';
import { PgBallotStore } from './ballots/pg-store.js';
import { PgEventStore } from './event/pg-store.js';
import { AuthService } from './auth/service.js';
import { PgAuthStore } from './auth/pg-store.js';
import { PgAdminStore } from './admin/pg-store.js';
import { StreamHub } from './stream/hub.js';
import { createLimits } from './rate-limit.js';
import { turnstileVerifier } from './turnstile.js';

const cfg = loadConfig();
const pool = new pg.Pool({ connectionString: cfg.databaseUrl });
const events = new PgEventStore(pool);
const app = buildApp({
  store: new PgBallotStore(pool),
  verifyChallenge: turnstileVerifier(cfg.turnstileSecret),
  deviceHashSecret: cfg.deviceHashSecret,
  limits: createLimits({ perIpPerMin: cfg.perIpPerMin, perDevicePerMin: cfg.perDevicePerMin }),
  trustCloudflare: cfg.trustCloudflare,
  trustProxy: cfg.trustProxy,
  event: { events, photoBaseUrl: cfg.photoBaseUrl },
  stream: new StreamHub({ events, photoBaseUrl: cfg.photoBaseUrl, publicUrl: cfg.publicUrl }),
  control: { events, publicUrl: cfg.publicUrl },
  admin: new PgAdminStore(pool),
  ...(cfg.photoDir ? { photoDir: cfg.photoDir } : {}),
  ...(cfg.staticDir ? { staticDir: cfg.staticDir } : {}),
  auth: new AuthService({ store: new PgAuthStore(pool), cookieSecure: cfg.cookieSecure }),
  checkDb: async () => {
    await pool.query('select 1');
    return true;
  },
});
await app.listen({ port: cfg.port, host: '0.0.0.0' });
console.log(`WorldVision server: http://localhost:${cfg.port}/api/health`);
