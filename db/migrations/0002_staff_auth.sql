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
