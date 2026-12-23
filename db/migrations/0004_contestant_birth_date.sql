-- Дата рождения участника: возраст нужен админке (возрастная категория, проверка
-- возрастного ценза) и служит основанием для родительского согласия (CN-04).
-- Персональные данные: наружу (GET /api/event, табло) не отдаются ни дата, ни
-- возраст — независимо от согласий.
ALTER TABLE contestants ADD COLUMN birth_date date;

-- Грубые границы (опечатка в годе). Точную проверку «не из будущего» делает
-- приложение: в CHECK нельзя current_date — он меняется со временем.
ALTER TABLE contestants ADD CONSTRAINT contestants_birth_date_sane
  CHECK (birth_date IS NULL OR birth_date BETWEEN date '1906-01-01' AND date '2100-01-01');
