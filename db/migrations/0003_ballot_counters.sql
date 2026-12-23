-- Счётчик принятых бюллетеней: см. docs/contracts/schema.sql (ballot_counters).
-- Было: count(*) по журналу на каждый бюллетень под блокировкой головы цепочки —
-- приём замедлялся тем сильнее, чем длиннее журнал (нагрузочный прогон 23.12.2026).
CREATE TABLE ballot_counters (
  event_id uuid    NOT NULL REFERENCES events(id),
  round_id uuid    NOT NULL,
  is_test  boolean NOT NULL,
  votes    integer NOT NULL DEFAULT 0 CHECK (votes >= 0),
  PRIMARY KEY (event_id, round_id, is_test)
);

-- Перенос того, что уже накоплено в журнале.
INSERT INTO ballot_counters (event_id, round_id, is_test, votes)
SELECT event_id, round_id, is_test, count(*)::int
  FROM ballots
 WHERE source = 'audience'
 GROUP BY event_id, round_id, is_test;
