import type { AuditItem, ControlState, EventDetail, EventStatus, NewContestant, Purpose, Role, Scene } from './types';

export const SCENES: { id: Scene; label: string }[] = [
  { id: 'idle', label: 'Заставка' },
  { id: 'intro', label: 'Интро' },
  { id: 'qr', label: 'QR' },
  { id: 'board', label: 'Табло' },
  { id: 'fight', label: 'Борьба' },
  { id: 'winner', label: 'Победитель' },
];

export const WINDOW_LABEL = { not_open: 'не открыто', open: 'открыто', closed: 'закрыто' } as const;

/** Что можно нажимать прямо сейчас. */
export interface Allowed {
  open: boolean;
  close: boolean;
  finaleStart: boolean;
  finaleReset: boolean;
  /** Почему нельзя запустить финал (для подсказки); null — можно. */
  finaleWhy: string | null;
}

export function allowed(s: ControlState): Allowed {
  let finaleWhy: string | null = null;
  if (s.mode !== 'equalize') finaleWhy = 'Режим «Все вместе» выключен';
  else if (s.window.status !== 'closed') finaleWhy = 'Сначала закройте окно голосования';
  else if (s.finale) finaleWhy = 'Финал уже запущен';
  return {
    open: s.window.status === 'not_open',
    close: s.window.status === 'open',
    finaleStart: finaleWhy === null,
    finaleReset: s.finale !== null && s.eventStatus === 'rehearsal',
    finaleWhy,
  };
}

/** Расхождение «сырые голоса ↔ показываемое» по каждому участнику. */
export interface CompareRow { code: string; raw: number; shown: number; rank: number; diff: number }

export function compare(s: ControlState): CompareRow[] {
  const raw = new Map(s.raw.map((r) => [r.code, r.points]));
  return s.display.map((d) => ({ code: d.code, raw: raw.get(d.code) ?? 0, shown: d.points, rank: d.rank, diff: d.points - (raw.get(d.code) ?? 0) }));
}

/** Что видит и может делать пользователь с этими ролями (сервер всё равно проверяет сам). */
export interface Caps { show: boolean; ballots: boolean; quarantine: boolean; audit: boolean; exports: boolean; contestants: boolean; events: boolean }

export function caps(roles: readonly Role[]): Caps {
  const has = (r: Role) => roles.includes(r);
  return { show: has('director'), ballots: has('admin') || has('auditor'), quarantine: has('admin'), audit: has('admin') || has('auditor'), exports: has('admin') || has('auditor'), contestants: has('admin'), events: has('admin') };
}

export const ROLE_LABEL: Record<Role, string> = { director: 'режиссёр', admin: 'администратор', auditor: 'аудитор' };

export const EXPORTS = [
  { kind: 'ballots_csv', label: 'Журнал голосов (CSV)', hint: 'Все бюллетени события: места, баллы, карантин, хэш' },
  { kind: 'report', label: 'Итоговый отчёт (JSON)', hint: 'Raw рядом с тем, что на табло, и проверка цепочки' },
  { kind: 'audit_log', label: 'Журнал действий (CSV)', hint: 'Кто и что делал на пульте' },
] as const;

export type ExportKind = (typeof EXPORTS)[number]['kind'];

/**
 * Имя файла из Content-Disposition. Имя приходит с сервера, но в браузере оно попадёт
 * в атрибут download, поэтому путь в нём не принимаем — только простое имя.
 */
export function filenameFrom(header: string | null | undefined, fallback: string): string {
  const name = /filename="([^"]*)"/.exec(header ?? '')?.[1]?.trim();
  return name && !/[\\/]/.test(name) && !name.startsWith('.') ? name : fallback;
}

const ACTION_LABEL: Record<string, string> = {
  'window.open': 'Окно открыто', 'window.close': 'Окно закрыто', 'scene.set': 'Сцена', 'overlay.set': 'Оверлей',
  'finale.start': 'Финал запущен', 'finale.reset': 'Финал сброшен', 'quarantine.on': 'Карантин', 'quarantine.off': 'Карантин снят', 'chain.check': 'Проверка цепочки',
  'export.ballots_csv': 'Выгрузка журнала голосов', 'export.report': 'Выгрузка отчёта', 'export.audit_log': 'Выгрузка журнала действий', 'export.chain_check': 'Проверка цепочки (выгрузка)',
};

/** Человекочитаемая строка журнала. */
export function auditLine(a: AuditItem): string {
  const base = ACTION_LABEL[a.action] ?? a.action;
  const p = a.payload as Record<string, any>;
  if (a.action === 'scene.set') return `${base}: ${p.scene}`;
  if (a.action === 'overlay.set') return `${base}: ${p.overlay} ${p.on ? 'вкл' : 'выкл'}`;
  if (a.action.startsWith('quarantine.')) return `${base}: ${(p.ballotIds ?? p.ids ?? []).length} шт. — ${p.reason ?? ''}`;
  if (a.action === 'chain.check') return `${base}: ${p.ok ? 'цела' : `НАРУШЕНА на seq ${p.brokenAtSeq}`} (${p.count})`;
  return base;
}

/** Выбор для массовых действий: добавить/убрать id. */
export function toggleId(sel: ReadonlySet<string>, id: string): Set<string> {
  const n = new Set(sel);
  if (n.has(id)) n.delete(id); else n.add(id);
  return n;
}

export const PURPOSE_LABEL: Record<Purpose, string> = {
  name_country: 'имя и страна', photo: 'фото', media: 'запись и трансляция', archive: 'архив',
};
export const PURPOSES: Purpose[] = ['name_country', 'photo', 'media', 'archive'];
/** Примеры способов подтверждения родительских прав (CN-04); окончательный список выбирает юрист. */
export const CONSENT_METHODS = ['подписанная форма', 'электронная подпись', 'email + второй канал', 'проверка документа'];

/** Импорт списком: строки «код;страна;имя[;порядок]» (разделитель ; или табуляция). Порядок по умолчанию — по строкам после startOrder. */
export function parseList(text: string, startOrder: number): { items: NewContestant[]; errors: string[] } {
  const items: NewContestant[] = [];
  const errors: string[] = [];
  let order = startOrder;
  text.split(/\r?\n/).forEach((raw, i) => {
    const line = raw.trim();
    if (!line) return;
    const [code = '', country = '', name = '', ord = ''] = line.split(/[;\t]/).map((x) => x.trim());
    const n = ord === '' ? ++order : Number(ord);
    if (!/^[A-Za-z0-9_-]{1,16}$/.test(code)) errors.push(`Строка ${i + 1}: неверный код «${code}»`);
    else if (!/^[A-Z]{2}$/.test(country.toUpperCase())) errors.push(`Строка ${i + 1}: страна — две латинские буквы`);
    else if (!name) errors.push(`Строка ${i + 1}: нет имени`);
    else if (!Number.isInteger(n) || n < 0) errors.push(`Строка ${i + 1}: порядок — целое число`);
    else items.push({ code, country: country.toUpperCase(), name, order: n });
  });
  const seen = new Set<string>();
  for (const it of items) { if (seen.has(it.code)) errors.push(`Код повторяется: ${it.code}`); seen.add(it.code); }
  return { items, errors };
}

export const STATUS_LABEL: Record<EventStatus, string> = {
  draft: 'черновик', configured: 'настроено', rehearsal: 'репетиция', live: 'бой', finished: 'завершено', archived: 'архив',
};

export interface StatusAction { to: EventStatus; label: string; text: string; steps: 1 | 2; danger: boolean }

/** Кнопки перехода между статусами для текущего статуса (сервер всё равно проверяет условия). */
export function statusActions(status: EventStatus): StatusAction[] {
  switch (status) {
    case 'configured': return [{ to: 'rehearsal', label: 'В репетицию', text: 'Голоса станут тестовыми и не попадут в итог. Проверьте участников и конфигурацию.', steps: 1, danger: false }];
    case 'rehearsal': return [
      { to: 'live', label: 'В бой', text: 'Начинается боевое событие: голоса считаются по-настоящему. Если репетиционное окно уже открывали, для боя будет заведено новое.', steps: 2, danger: true },
      { to: 'configured', label: 'Назад к настройке', text: 'Репетиция остановится, конфигурацию снова можно будет править.', steps: 1, danger: false },
    ];
    case 'live': return [
      { to: 'finished', label: 'Завершить событие', text: 'Данные и конфигурация будут заморожены. Окно голосования должно быть закрыто.', steps: 2, danger: true },
      { to: 'rehearsal', label: 'Откат в репетицию', text: 'Возможен, только пока нет ни одного боевого бюллетеня.', steps: 1, danger: false },
    ];
    case 'finished': return [{ to: 'archived', label: 'В архив', text: 'Событие станет доступным только для чтения.', steps: 1, danger: false }];
    default: return [];
  }
}

/** Что заблокировано для правки: всё (событие завершено) или только scoring/features (окно открыто, BRQ-03a). */
export function configLock(e: Pick<EventDetail, 'status' | 'windowStatus'>): 'frozen' | 'window' | null {
  if (e.status === 'finished' || e.status === 'archived') return 'frozen';
  if (e.windowStatus === 'open' || (e.status === 'live' && e.windowStatus === 'closed')) return 'window';
  return null;
}

export function getPath(o: any, path: string): any {
  return path.split('.').reduce((a, k) => (a === undefined || a === null ? undefined : a[k]), o);
}

/** Неизменяемая запись по пути «a.b.c»: исходный объект не трогаем. */
export function setPath<T extends Record<string, any>>(o: T, path: string, value: unknown): T {
  const [k, ...rest] = path.split('.');
  const out: any = { ...o };
  out[k!] = rest.length ? setPath(o[k!] && typeof o[k!] === 'object' ? o[k!] : {}, rest.join('.'), value) : value;
  return out;
}

/** «12, 10; 8 7» → [12,10,8,7]; нечисловое → null (форма покажет ошибку). */
export function parseNumbers(text: string): number[] | null {
  const parts = text.split(/[\s,;]+/).filter(Boolean);
  const nums = parts.map(Number);
  return parts.length > 0 && nums.every((n) => Number.isFinite(n)) ? nums : null;
}

export function parseLocales(text: string): string[] {
  return [...new Set(text.split(/[\s,;]+/).map((x) => x.trim()).filter(Boolean))];
}
