-- WorldVision: схема БД (PostgreSQL 15+). Версия 0.1, 2026-12-23.
-- Источник истины по смыслу: ARCHITECTURE.md §4. Здесь они воплощены в DDL.
-- Роли БД:
--   wv_owner  — владелец схемы, выполняет миграции
--   wv_app    — роль приложения: INSERT/SELECT на журналы, без UPDATE/DELETE (BR-01, BRQ-11)
-- Статус: черновик. Применена на PostgreSQL 19 beta (встроенный в тесты apps/server) вместе с приёмом голосов; на PostgreSQL 15/16 отдельно не проверялась.

CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- ---------- типы ----------
CREATE TYPE event_status   AS ENUM ('draft','configured','rehearsal','live','finished','archived');
CREATE TYPE window_status  AS ENUM ('not_open','open','closed');
CREATE TYPE vote_channel   AS ENUM ('venue','online');
CREATE TYPE vote_source    AS ENUM ('audience','jury');
CREATE TYPE consent_purpose AS ENUM ('name_country','photo','media','archive');

-- ---------- события ----------
CREATE TABLE events (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name           text NOT NULL,
  status         event_status NOT NULL DEFAULT 'draft',
  config         jsonb NOT NULL,
  config_version integer NOT NULL DEFAULT 1,
  created_at     timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE event_config_versions (
  id         bigserial PRIMARY KEY,
  event_id   uuid NOT NULL REFERENCES events(id),
  version    integer NOT NULL,
  config     jsonb NOT NULL,
  actor      text NOT NULL,
  ts         timestamptz NOT NULL DEFAULT now(),
  UNIQUE (event_id, version)
);

-- ---------- участники и согласия ----------
CREATE TABLE contestants (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  event_id   uuid NOT NULL REFERENCES events(id),
  code       text NOT NULL,                 -- для ?c=<код>
  country    text NOT NULL,                 -- ISO 3166-1 alpha-2
  name       text NOT NULL,
  birth_date date,                          -- возраст считаем от неё; наружу не отдаётся
  sort_order integer NOT NULL,
  photo_key  text,                          -- ключ в хранилище/CDN
  flag       text,
  active     boolean NOT NULL DEFAULT true,
  UNIQUE (event_id, code),
  UNIQUE (id, event_id),                    -- для составных внешних ключей
  CONSTRAINT contestants_birth_date_sane
    CHECK (birth_date IS NULL OR birth_date BETWEEN date '1906-01-01' AND date '2100-01-01')
);

-- Журнал согласий и отзывов (CN-06). Действующее согласие = последняя запись по (contestant, purpose).
CREATE TABLE consent_records (
  id            bigserial PRIMARY KEY,
  contestant_id uuid NOT NULL REFERENCES contestants(id),
  purpose       consent_purpose NOT NULL,
  granted       boolean NOT NULL,
  text_version  text NOT NULL,
  method        text NOT NULL,              -- способ подтверждения родительских прав (CN-04)
  proof_ref     text,
  actor         text NOT NULL,
  ts            timestamptz NOT NULL DEFAULT now(),
  expires_at    timestamptz
);
CREATE INDEX consent_latest_idx ON consent_records (contestant_id, purpose, ts DESC);

CREATE VIEW contestant_consent AS
SELECT DISTINCT ON (contestant_id, purpose)
       contestant_id, purpose, granted AND (expires_at IS NULL OR expires_at > now()) AS active
FROM consent_records
ORDER BY contestant_id, purpose, ts DESC;

-- ---------- раунды ----------
CREATE TABLE rounds (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  event_id   uuid NOT NULL REFERENCES events(id),
  kind       text NOT NULL DEFAULT 'general',
  status     window_status NOT NULL DEFAULT 'not_open',
  opens_at   timestamptz,
  closes_at  timestamptz,
  UNIQUE (id, event_id)
);

-- ---------- журнал бюллетеней (append-only) ----------
CREATE TABLE ballots (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  seq         bigint GENERATED ALWAYS AS IDENTITY UNIQUE,   -- порядок в цепочке
  event_id    uuid NOT NULL,
  round_id    uuid NOT NULL,
  channel     vote_channel NOT NULL DEFAULT 'venue',
  source      vote_source  NOT NULL DEFAULT 'audience',
  device_hash bytea,                         -- HMAC(deviceId); для судей NULL
  judge_id    uuid,                          -- для source = 'jury' (R2)
  vote_id     uuid NOT NULL UNIQUE,
  is_test     boolean NOT NULL DEFAULT false, -- голоса симулятора, не попадают в боевой tally
  created_at  timestamptz NOT NULL DEFAULT now(),
  prev_hash   bytea NOT NULL,
  hash        bytea NOT NULL,
  FOREIGN KEY (round_id, event_id) REFERENCES rounds (id, event_id),
  CHECK ( (source = 'audience' AND device_hash IS NOT NULL AND judge_id IS NULL)
       OR (source = 'jury'     AND judge_id IS NOT NULL    AND device_hash IS NULL) )
);
-- один бюллетень на устройство за раунд (BR-02, BR-13)
CREATE UNIQUE INDEX ballots_dedup_audience
  ON ballots (event_id, round_id, channel, device_hash) WHERE source = 'audience' AND NOT is_test;
CREATE UNIQUE INDEX ballots_dedup_jury
  ON ballots (event_id, round_id, judge_id) WHERE source = 'jury';

CREATE TABLE ballot_picks (
  ballot_id     uuid NOT NULL REFERENCES ballots(id),
  event_id      uuid NOT NULL,
  rank          smallint NOT NULL CHECK (rank >= 1),
  contestant_id uuid NOT NULL,
  points        integer NOT NULL CHECK (points >= 0),   -- снимок баллов на момент голоса
  PRIMARY KEY (ballot_id, rank),
  UNIQUE (ballot_id, contestant_id),                     -- один участник один раз
  FOREIGN KEY (contestant_id, event_id) REFERENCES contestants (id, event_id)
);

-- Карантин: слой поверх raw, последняя запись по ballot определяет состояние.
CREATE TABLE ballot_flags (
  id         bigserial PRIMARY KEY,
  ballot_id  uuid NOT NULL REFERENCES ballots(id),
  event_id   uuid NOT NULL,
  quarantined boolean NOT NULL,
  reason     text NOT NULL,
  actor      text NOT NULL,
  approved_by text,                                  -- второе подтверждение (см. ADR, вопрос 4)
  ts         timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ballot_flags_latest_idx ON ballot_flags (ballot_id, ts DESC);

-- Действующий набор бюллетеней для tally: не тестовые и не в карантине.
CREATE VIEW valid_ballots AS
SELECT b.*
FROM ballots b
LEFT JOIN LATERAL (
  SELECT quarantined FROM ballot_flags f WHERE f.ballot_id = b.id ORDER BY ts DESC LIMIT 1
) lf ON true
WHERE NOT b.is_test AND COALESCE(lf.quarantined, false) = false;

CREATE VIEW tally AS
SELECT vb.event_id, vb.round_id, vb.source, p.contestant_id, sum(p.points) AS points,
       count(*) FILTER (WHERE p.rank = 1) AS rank1_count,
       count(*) FILTER (WHERE p.rank = 2) AS rank2_count,
       count(*) FILTER (WHERE p.rank = 3) AS rank3_count,
       count(*) FILTER (WHERE p.rank = 4) AS rank4_count,
       count(*) FILTER (WHERE p.rank = 5) AS rank5_count
FROM valid_ballots vb JOIN ballot_picks p ON p.ballot_id = vb.id
GROUP BY vb.event_id, vb.round_id, vb.source, p.contestant_id;
-- Ничья по правилу Eurovision (D-24): сортировка points DESC, rank1_count DESC, rank2_count DESC, ...
-- Для шкалы с N > 5 выборов расчёт по рангам делает приложение.

-- ---------- аудит ----------
CREATE TABLE audit_log (
  id        bigserial PRIMARY KEY,
  event_id  uuid REFERENCES events(id),
  actor     text NOT NULL,
  action    text NOT NULL,
  payload   jsonb NOT NULL DEFAULT '{}',
  ts        timestamptz NOT NULL DEFAULT now()
);

-- опционально: запись показа для replay
CREATE TABLE display_frames (
  id       bigserial PRIMARY KEY,
  event_id uuid NOT NULL REFERENCES events(id),
  ts       timestamptz NOT NULL DEFAULT now(),
  payload  jsonb NOT NULL
);

-- ---------- неизменяемость (BR-01, BRQ-11) ----------
CREATE FUNCTION forbid_mutation() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'table % is append-only', TG_TABLE_NAME;
END $$;

CREATE TRIGGER ballots_append_only        BEFORE UPDATE OR DELETE ON ballots        FOR EACH ROW EXECUTE FUNCTION forbid_mutation();
CREATE TRIGGER ballot_picks_append_only   BEFORE UPDATE OR DELETE ON ballot_picks   FOR EACH ROW EXECUTE FUNCTION forbid_mutation();
CREATE TRIGGER ballot_flags_append_only   BEFORE UPDATE OR DELETE ON ballot_flags   FOR EACH ROW EXECUTE FUNCTION forbid_mutation();
CREATE TRIGGER consent_records_append_only BEFORE UPDATE OR DELETE ON consent_records FOR EACH ROW EXECUTE FUNCTION forbid_mutation();
CREATE TRIGGER audit_log_append_only      BEFORE UPDATE OR DELETE ON audit_log      FOR EACH ROW EXECUTE FUNCTION forbid_mutation();

-- Хэш-цепочка: одна «голова» на событие, запись в одной транзакции под блокировкой головы.
CREATE TABLE chain_heads (
  event_id  uuid PRIMARY KEY REFERENCES events(id),
  last_seq  bigint,
  last_hash bytea NOT NULL DEFAULT decode(repeat('00', 32), 'hex')  -- начало цепочки: 32 нулевых байта
);
-- Приложение: BEGIN; SELECT ... FROM chain_heads WHERE event_id=$1 FOR UPDATE;
--   hash = sha256(prev_hash || canonical(ballot+picks)); INSERT ballots/picks; UPDATE chain_heads; COMMIT.
-- Ответ «принято» отправляется только после COMMIT (RPO = 0, NFR-04).

-- Число принятых бюллетеней (счётчик «проголосовало N» на табло, D-29).
-- Отдельная строка вместо count(*) по журналу: подсчёт идёт под блокировкой головы цепочки,
-- то есть сериализует все записи, и полный перебор замедлял бы приём тем сильнее, чем длиннее журнал.
CREATE TABLE ballot_counters (
  event_id uuid    NOT NULL REFERENCES events(id),
  round_id uuid    NOT NULL,
  is_test  boolean NOT NULL,
  votes    integer NOT NULL DEFAULT 0 CHECK (votes >= 0),
  PRIMARY KEY (event_id, round_id, is_test)
);

-- ---------- права ----------
-- CREATE ROLE wv_app LOGIN;
-- GRANT SELECT, INSERT ON ballots, ballot_picks, ballot_flags, consent_records, audit_log TO wv_app;
-- GRANT USAGE ON ALL SEQUENCES IN SCHEMA public TO wv_app;
-- GRANT SELECT, INSERT, UPDATE ON events, contestants, rounds, chain_heads, ballot_counters TO wv_app;
-- GRANT SELECT, INSERT ON event_config_versions, display_frames TO wv_app;
-- Удаление данных по политике хранения выполняет wv_owner отдельной процедурой с записью в audit_log.
-- Сотрудники пульта и их сессии (ADR-013, US-406, NFR-23): пароль + TOTP, роли, сессия до 8 ч.
CREATE TABLE staff_users (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  username       text NOT NULL UNIQUE CHECK (username = lower(username) AND length(username) BETWEEN 3 AND 40),
  password_hash  text NOT NULL,                      -- scrypt$N$r$p$соль$хэш
  totp_secret    text NOT NULL,                      -- base32; вход без кода невозможен
  totp_last_step bigint NOT NULL DEFAULT 0,          -- последний принятый 30-секундный шаг: код не работает дважды
  roles          text[] NOT NULL CHECK (cardinality(roles) > 0 AND roles <@ ARRAY['director','admin','auditor']),
  active         boolean NOT NULL DEFAULT true,
  created_at     timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE staff_sessions (
  token_hash bytea PRIMARY KEY,                      -- SHA-256 от токена; сам токен есть только в cookie
  user_id    uuid NOT NULL REFERENCES staff_users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz,
  ip         text
);
CREATE INDEX staff_sessions_user_idx ON staff_sessions (user_id);
