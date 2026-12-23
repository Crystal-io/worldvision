import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import pg from 'pg';
import { loadConfig } from './config.js';

// Простой накатчик: применяет db/migrations/*.sql по порядку, один раз каждый.
const dir = resolve(import.meta.dirname, '../../../db/migrations');
const client = new pg.Client({ connectionString: loadConfig().databaseUrl });
await client.connect();
await client.query('create table if not exists schema_migrations (name text primary key, applied_at timestamptz not null default now())');
const done = new Set((await client.query('select name from schema_migrations')).rows.map((r) => r.name as string));
for (const f of readdirSync(dir).filter((x) => x.endsWith('.sql')).sort()) {
  if (done.has(f)) continue;
  console.log('apply', f);
  await client.query('begin');
  try {
    await client.query(readFileSync(resolve(dir, f), 'utf8'));
    await client.query('insert into schema_migrations(name) values ($1)', [f]);
    await client.query('commit');
  } catch (e) {
    await client.query('rollback');
    throw e;
  }
}
await client.end();
console.log('migrations ok');
