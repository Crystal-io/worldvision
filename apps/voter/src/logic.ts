import type { Contestant, EventPublic } from './types.js';

type Scoring = EventPublic['scoring'];

/** Добавить участника в конец списка выбора или убрать, если он уже выбран. Лишнего сверх N не добавляет. */
export function togglePick(picks: readonly string[], code: string, max: number): string[] {
  if (picks.includes(code)) return picks.filter((c) => c !== code);
  return picks.length >= max ? [...picks] : [...picks, code];
}

/** Сдвинуть выбор выше (-1) или ниже (+1). */
export function movePick(picks: readonly string[], code: string, dir: -1 | 1): string[] {
  const i = picks.indexOf(code);
  const j = i + dir;
  if (i < 0 || j < 0 || j >= picks.length) return [...picks];
  const out = [...picks];
  [out[i], out[j]] = [out[j]!, out[i]!];
  return out;
}

/** Можно ли переходить к подтверждению (D-23: ровно N или от 1 до N). */
export function canReview(picks: readonly string[], s: Scoring): boolean {
  return s.allowPartial ? picks.length >= 1 && picks.length <= s.picksPerBallot : picks.length === s.picksPerBallot;
}

/** Стартовый выбор: сохранённый черновик, очищенный от выбывших участников; иначе предвыбор из ?c= на первом месте (US-102). */
export function initialPicks(ev: EventPublic, stored: readonly string[] | null): string[] {
  const known = new Set(ev.contestants.map((c) => c.code));
  const max = ev.scoring.picksPerBallot;
  const base = (stored ?? []).filter((c, i, a) => known.has(c) && a.indexOf(c) === i).slice(0, max);
  if (ev.preselect && known.has(ev.preselect) && !base.includes(ev.preselect)) {
    return [ev.preselect, ...base].slice(0, max);
  }
  return base;
}

const norm = (s: string) => s.toLocaleLowerCase().normalize('NFKD').replace(/\p{M}/gu, '');

/** Поиск по имени и стране + фильтр по стране (US-103). Участники без имени ищутся по коду. */
export function filterContestants(list: readonly Contestant[], query: string, country: string): Contestant[] {
  const q = norm(query.trim());
  return list.filter((c) => {
    if (country && c.country !== country) return false;
    if (!q) return true;
    return norm(`${c.name ?? ''} ${c.country} ${c.code}`).includes(q);
  });
}

export function countries(list: readonly Contestant[]): string[] {
  return [...new Set(list.map((c) => c.country))].sort();
}

/** Флаг-эмодзи по коду страны ISO 3166-1 alpha-2; для неизвестного — пустая строка. */
export function flagEmoji(country: string): string {
  if (!/^[A-Za-z]{2}$/.test(country)) return '';
  return String.fromCodePoint(...[...country.toUpperCase()].map((ch) => 0x1f1a5 + ch.charCodeAt(0)));
}
