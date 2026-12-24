import { describe, expect, it } from 'vitest';
import { allowed, caps, compare, filenameFrom } from '../src/logic';
import type { ControlState } from '../src/types';

const st = (o: Partial<ControlState> = {}, w: ControlState['window']['status'] = 'open'): ControlState => ({
  eventId: 'e', name: 'T', eventStatus: 'live', window: { status: w, opensAt: null, closesAt: null, graceSec: 5 },
  scene: 'board', overlay: null, phase: 'live', mode: 'real', finale: null, ballots: 0, quarantined: 0, quarantineRequiresApprover: false, voteUrl: 'https://v.org/', qrCaption: null, qr: { code: null, closeAt: null }, boardsConnected: 0, raw: [], display: [], ...o,
});

describe('allowed', () => {
  it('окно: открыть только из not_open, закрыть только из open', () => {
    expect(allowed(st({}, 'not_open'))).toMatchObject({ open: true, close: false });
    expect(allowed(st({}, 'open'))).toMatchObject({ open: false, close: true });
    expect(allowed(st({}, 'closed'))).toMatchObject({ open: false, close: false });
  });
  it('финал: режим, окно, повтор', () => {
    expect(allowed(st({ mode: 'real' }, 'closed')).finaleWhy).toMatch(/выключен/);
    expect(allowed(st({ mode: 'equalize' }, 'open')).finaleWhy).toMatch(/закройте/);
    expect(allowed(st({ mode: 'equalize' }, 'closed')).finaleStart).toBe(true);
    const running = st({ mode: 'equalize', finale: { startedAt: '', durationSec: 10, t: 0.1 } }, 'closed');
    expect(allowed(running).finaleStart).toBe(false);
  });
  it('сброс финала только в репетиции', () => {
    const f = { startedAt: '', durationSec: 10, t: 0.1 };
    expect(allowed(st({ finale: f, eventStatus: 'live' }, 'closed')).finaleReset).toBe(false);
    expect(allowed(st({ finale: f, eventStatus: 'rehearsal' }, 'closed')).finaleReset).toBe(true);
  });
});

describe('compare', () => {
  it('разница показываемого и raw', () => {
    const r = compare(st({ raw: [{ code: 'A', points: 5 }, { code: 'B', points: 9 }], display: [{ code: 'B', points: 12, rank: 1 }, { code: 'A', points: 5, rank: 2 }] }));
    expect(r).toEqual([{ code: 'B', raw: 9, shown: 12, rank: 1, diff: 3 }, { code: 'A', raw: 5, shown: 5, rank: 2, diff: 0 }]);
  });
});

describe('caps', () => {
  it('роли → разделы', () => {
    expect(caps(['director'])).toEqual({ show: true, ballots: false, quarantine: false, audit: false, exports: false, contestants: false, events: false });
    expect(caps(['admin'])).toEqual({ show: false, ballots: true, quarantine: true, audit: true, exports: true, contestants: true, events: true });
    expect(caps(['auditor'])).toEqual({ show: false, ballots: true, quarantine: false, audit: true, exports: true, contestants: false, events: false });
    expect(caps(['director', 'admin']).quarantine).toBe(true);
  });
});

import { auditLine, toggleId } from '../src/logic';

describe('аудит и выбор', () => {
  const row = (action: string, payload: Record<string, unknown>) => ({ id: 1, ts: '', actor: 'director', action, payload });
  it('строки журнала', () => {
    expect(auditLine(row('scene.set', { scene: 'winner' }))).toBe('Сцена: winner');
    expect(auditLine(row('quarantine.on', { ballotIds: ['a', 'b'], reason: 'повтор' }))).toBe('Карантин: 2 шт. — повтор');
    expect(auditLine(row('chain.check', { ok: false, count: 9, brokenAtSeq: 4 }))).toMatch(/НАРУШЕНА на seq 4/);
    expect(auditLine(row('unknown.x', {}))).toBe('unknown.x');
  });
  it('toggleId не мутирует исходный набор', () => {
    const a = new Set(['x']);
    const b = toggleId(a, 'y');
    expect([...a]).toEqual(['x']);
    expect([...toggleId(b, 'x')]).toEqual(['y']);
  });
});

import { age, ageLabel, birthDateError, parseList, photoPreviewUrl } from '../src/logic';

describe('parseList', () => {
  it('разбирает строки, порядок продолжается, флаг — из страны', () => {
    const r = parseList('UA;ua;Соня\nAM\tAM\tАни\tt5\n\nGE;GE;Нико;9', 10);
    expect(r.items.map((x) => [x.code, x.country, x.order])).toEqual([['UA', 'UA', 11], ['GE', 'GE', 9]]);
    expect(r.items[0]!.flag).toBe('\u{1F1FA}\u{1F1E6}');
    expect(r.errors).toEqual(['Строка 2: дата рождения — вид 2012-04-25']);
  });
  it('дата рождения — необязательный четвёртый столбец, порядок остаётся последним', () => {
    const r = parseList('UA;UA;Соня;2012-04-25\nAM;AM;Ани;2011-09-03;7\nGE;GE;Нико;4', 0);
    expect(r.errors).toEqual([]);
    expect(r.items.map((x) => [x.code, x.birthDate ?? null, x.order])).toEqual([
      ['UA', '2012-04-25', 1], ['AM', '2011-09-03', 7], ['GE', null, 4],
    ]);
  });
  it('ошибки: код, страна не из ISO, имя, дата, дубли', () => {
    const r = parseList('bad code;UA;X\nUA;UKR;X\nUA;UA;\nZZ;ZZ;X\nQ;UA;a\nQ;UA;b\nKZ;KZ;c;2030-01-01', 0);
    expect(r.errors).toEqual([
      'Строка 1: неверный код «bad code»',
      'Строка 2: «UKR» — не код страны ISO 3166-1 (например, UA)',
      'Строка 3: нет имени',
      'Строка 4: «ZZ» — не код страны ISO 3166-1 (например, UA)',
      'Строка 7: дата рождения в будущем',
      'Код повторяется: Q',
    ]);
  });
});

describe('возраст и дата рождения', () => {
  const now = new Date('2026-12-23T12:00:00Z');
  it('полных лет: день рождения ещё не наступил — на год меньше', () => {
    expect(age('2012-04-25', now)).toBe(14);
    expect(age('2012-12-24', now)).toBe(13);
    expect(age('2012-12-23', now)).toBe(14);
    expect(age(null, now)).toBe(null);
    expect(age('не дата', now)).toBe(null);
  });
  it('подпись склоняется', () => {
    expect(ageLabel(1)).toBe('1 год');
    expect(ageLabel(3)).toBe('3 года');
    expect(ageLabel(11)).toBe('11 лет');
    expect(ageLabel(21)).toBe('21 год');
    expect(ageLabel(null)).toBe('—');
  });
  it('проверка даты: пусто можно, будущее и несуществующее — нет', () => {
    expect(birthDateError('', now)).toBe(null);
    expect(birthDateError('2012-04-25', now)).toBe(null);
    expect(birthDateError('2012-02-31', now)).toBe('Такой даты нет');
    expect(birthDateError('2027-01-01', now)).toBe('Дата рождения в будущем');
    expect(birthDateError('25.04.2012', now)).toMatch(/вид 2012-04-25/);
    expect(birthDateError('1800-01-01', now)).toBe('Проверьте год рождения');
  });
});

describe('предпросмотр фото', () => {
  it('загруженный ключ отдаётся сервером, внешний путь — нет', () => {
    expect(photoPreviewUrl('a1b2.jpg')).toBe('/photos/a1b2.jpg');
    expect(photoPreviewUrl('photos/ua.jpg')).toBe(null);
    expect(photoPreviewUrl(null)).toBe(null);
  });
});

import { configLock, getPath, parseLocales, parseNumbers, setPath, statusActions } from '../src/logic';

describe('конфиг: помощники формы', () => {
  it('setPath не мутирует и создаёт недостающие ветки', () => {
    const a = { scoring: { picksPerBallot: 5 }, x: 1 };
    const b = setPath(a, 'scoring.picksPerBallot', 3);
    expect(a.scoring.picksPerBallot).toBe(5);
    expect(b).toEqual({ scoring: { picksPerBallot: 3 }, x: 1 });
    expect(setPath({}, 'equalize.banner.ru', 'Вместе')).toEqual({ equalize: { banner: { ru: 'Вместе' } } });
    expect(getPath(b, 'scoring.picksPerBallot')).toBe(3);
    expect(getPath(b, 'a.b.c')).toBeUndefined();
  });
  it('числа и языки', () => {
    expect(parseNumbers('12, 10; 8 7\n6')).toEqual([12, 10, 8, 7, 6]);
    expect(parseNumbers('12, x')).toBeNull();
    expect(parseNumbers('')).toBeNull();
    expect(parseLocales('ru, en ru;pt-BR')).toEqual(['ru', 'en', 'pt-BR']);
  });
  it('переходы статусов: двойное подтверждение для боя и завершения', () => {
    expect(statusActions('draft')).toEqual([]);
    expect(statusActions('configured').map((x) => x.to)).toEqual(['rehearsal']);
    expect(statusActions('rehearsal').find((x) => x.to === 'live')!.steps).toBe(2);
    expect(statusActions('live').find((x) => x.to === 'finished')!.steps).toBe(2);
    expect(statusActions('archived')).toEqual([]);
  });
  it('блокировки конфигурации', () => {
    expect(configLock({ status: 'configured', windowStatus: 'not_open' })).toBeNull();
    expect(configLock({ status: 'rehearsal', windowStatus: 'closed' })).toBeNull();
    expect(configLock({ status: 'live', windowStatus: 'open' })).toBe('window');
    expect(configLock({ status: 'live', windowStatus: 'closed' })).toBe('window');
    expect(configLock({ status: 'finished', windowStatus: 'closed' })).toBe('frozen');
  });
});

describe('имя файла выгрузки', () => {
  it('берётся из Content-Disposition', () => {
    expect(filenameFrom('attachment; filename="ballots-Demo-2026.csv"', 'x.txt')).toBe('ballots-Demo-2026.csv');
  });
  it('без заголовка, с путём или со скрытым именем — запасное', () => {
    expect(filenameFrom(null, 'report.json')).toBe('report.json');
    expect(filenameFrom('attachment', 'report.json')).toBe('report.json');
    expect(filenameFrom('attachment; filename=""', 'report.json')).toBe('report.json');
    expect(filenameFrom('attachment; filename="../../.ssh/authorized_keys"', 'report.json')).toBe('report.json');
    expect(filenameFrom('attachment; filename="a\\b.csv"', 'report.json')).toBe('report.json');
    expect(filenameFrom('attachment; filename=".bashrc"', 'report.json')).toBe('report.json');
  });
});

describe('журнал: строки выгрузок', () => {
  it('действия export.* подписаны по-русски', () => {
    const row = (action: string) => ({ id: 1, ts: '2026-12-23T10:00:00Z', actor: 'boss', action, payload: {} });
    expect(auditLine(row('export.ballots_csv'))).toContain('Выгрузка журнала голосов');
    expect(auditLine(row('export.report'))).toContain('Выгрузка отчёта');
  });
});
