import { canonical, validateScoringConfig, DEFAULT_SCORING } from '@worldvision/engine';

export interface ConfigError { path: string; message: string }
export type ConfigResult = { ok: true; config: Record<string, any> } | { ok: false; errors: ConfigError[] };

/** Полная конфигурация по умолчанию: сохраняем всегда явно, чтобы версия описывала событие целиком. */
export function defaultConfig(): Record<string, any> {
  return {
    locales: ['ru'],
    texts: {},
    voting: { graceSec: 5, windowCloseAt: null },
    scoring: { ...DEFAULT_SCORING, scale: [...DEFAULT_SCORING.scale] },
    features: { equalize: false, showVotedCount: true },
    equalize: { strategy: 'converge_to_max', finaleDurationSec: 20, target: null, banner: {} },
    display: { qrShowVoted: false },
    quarantine: { requireApprover: false },
  };
}

const isObj = (v: unknown): v is Record<string, any> => !!v && typeof v === 'object' && !Array.isArray(v);

/** Допустимые ключи по разделам: опечатка вроде `scoring.pickPerBallot` не должна молча сохраниться. */
const SHAPE: Record<string, readonly string[]> = {
  '': ['voting', 'scoring', 'channels', 'sources', 'features', 'equalize', 'scoreboard', 'limits', 'locales', 'texts', 'display', 'quarantine'],
  voting: ['graceSec', 'windowCloseAt'],
  scoring: ['scale', 'picksPerBallot', 'allowPartial'],
  channels: ['venue', 'online'],
  sources: ['audience', 'jury'],
  features: ['equalize', 'showVotedCount'],
  equalize: ['strategy', 'finaleDurationSec', 'easing', 'target', 'banner'],
  scoreboard: ['refreshMs', 'topN', 'topHighlight', 'freezeAllowed'],
  limits: ['perIpPerMin', 'perDevicePerRound'],
  display: ['qrShowVoted'],
  quarantine: ['requireApprover'],
};

const LOCALE = /^[a-z]{2}(-[A-Z]{2})?$/;
const STRATEGIES = ['converge_to_max', 'converge_to_mean', 'fixed_target'];

function merge(base: Record<string, any>, over: Record<string, any>): Record<string, any> {
  const out: Record<string, any> = { ...base };
  for (const [k, v] of Object.entries(over)) {
    // разделы со словарями (texts, banner) заменяются целиком, остальные — по ключам
    out[k] = isObj(v) && isObj(base[k]) && k !== 'texts' && k !== 'banner' ? merge(base[k], v) : v;
  }
  return out;
}

export function validateEventConfig(raw: unknown): ConfigResult {
  const errors: ConfigError[] = [];
  const err = (path: string, message: string) => errors.push({ path, message });
  if (!isObj(raw)) return { ok: false, errors: [{ path: '', message: 'Конфигурация должна быть объектом' }] };

  for (const k of Object.keys(raw)) if (!SHAPE['']!.includes(k)) err(k, 'Неизвестный раздел конфигурации');
  for (const [sec, keys] of Object.entries(SHAPE)) {
    if (!sec || raw[sec] === undefined) continue;
    if (!isObj(raw[sec])) { if (sec !== 'locales') err(sec, 'Ожидался объект'); continue; }
    for (const k of Object.keys(raw[sec])) if (!keys.includes(k)) err(`${sec}.${k}`, 'Неизвестная настройка');
  }
  if (errors.length) return { ok: false, errors };

  const c = merge(defaultConfig(), raw);

  // языки
  if (!Array.isArray(c.locales) || c.locales.length < 1 || c.locales.length > 5 || !c.locales.every((l: unknown) => typeof l === 'string' && LOCALE.test(l)) || new Set(c.locales).size !== c.locales.length) {
    err('locales', 'От 1 до 5 уникальных языков вида ru, en, pt-BR');
  }
  const locales: string[] = Array.isArray(c.locales) ? c.locales : [];

  // тексты: ссылки на правила и privacy notice (UC-03 п.4)
  if (!isObj(c.texts)) err('texts', 'Ожидался объект «язык → тексты»');
  else {
    for (const [loc, t] of Object.entries<any>(c.texts)) {
      if (!locales.includes(loc)) { err(`texts.${loc}`, 'Язык не входит в locales'); continue; }
      if (!isObj(t)) { err(`texts.${loc}`, 'Ожидался объект'); continue; }
      for (const [k, v] of Object.entries(t)) {
        if (typeof v !== 'string' || v.length > 500) err(`texts.${loc}.${k}`, 'Строка до 500 символов');
        else if (/Url$/.test(k) && v !== '' && !/^https?:\/\/[^\s]+$/.test(v)) err(`texts.${loc}.${k}`, 'Нужна ссылка http(s)://…');
      }
    }
  }

  // окно
  const v = c.voting;
  if (!Number.isInteger(v.graceSec) || v.graceSec < 0 || v.graceSec > 60) err('voting.graceSec', 'Целое от 0 до 60');
  if (v.windowCloseAt !== null && (typeof v.windowCloseAt !== 'string' || Number.isNaN(Date.parse(v.windowCloseAt)))) err('voting.windowCloseAt', 'Дата ISO 8601 или null');

  // шкала (BRQ-03a)
  const s = c.scoring;
  if (!Array.isArray(s.scale) || s.scale.length > 20 || !s.scale.every((x: unknown) => Number.isInteger(x))) err('scoring.scale', 'Список целых баллов (до 20 штук)');
  else if (typeof s.picksPerBallot !== 'number' || typeof s.allowPartial !== 'boolean') {
    if (typeof s.picksPerBallot !== 'number') err('scoring.picksPerBallot', 'Целое от 1 до 10');
    if (typeof s.allowPartial !== 'boolean') err('scoring.allowPartial', 'true или false');
  } else for (const m of validateScoringConfig(s)) err('scoring', m);

  // режим и финал
  const f = c.features;
  if (typeof f.equalize !== 'boolean') err('features.equalize', 'true или false');
  if (typeof f.showVotedCount !== 'boolean') err('features.showVotedCount', 'true или false');
  const e = c.equalize;
  if (!STRATEGIES.includes(e.strategy)) err('equalize.strategy', STRATEGIES.join(' | '));
  if (!Number.isInteger(e.finaleDurationSec) || e.finaleDurationSec < 5 || e.finaleDurationSec > 300) err('equalize.finaleDurationSec', 'Целое от 5 до 300 секунд');
  if (e.target !== null && (!Number.isInteger(e.target) || e.target < 0)) err('equalize.target', 'Целое ≥ 0 или null');
  if (!isObj(e.banner) || !Object.entries(e.banner).every(([l, t]) => locales.includes(l) && typeof t === 'string' && t.trim().length >= 1 && t.length <= 120)) err('equalize.banner', 'Надписи финала по языкам из locales, 1–120 символов');
  else if (f.equalize === true) {
    if (!e.banner[locales[0] ?? 'ru']) err('equalize.banner', `При включённом режиме «Все вместе» нужна надпись финала на языке ${locales[0]}`);
    if (e.strategy === 'fixed_target' && e.target === null) err('equalize.target', 'Для fixed_target нужно задать target');
  }

  // прочее
  if (typeof c.display.qrShowVoted !== 'boolean') err('display.qrShowVoted', 'true или false');
  if (typeof c.quarantine.requireApprover !== 'boolean') err('quarantine.requireApprover', 'true или false');
  if (c.scoreboard) {
    const b = c.scoreboard;
    if (b.refreshMs !== undefined && (!Number.isInteger(b.refreshMs) || b.refreshMs < 100 || b.refreshMs > 5000)) err('scoreboard.refreshMs', 'От 100 до 5000 мс');
    if (b.topN !== undefined && (!Number.isInteger(b.topN) || b.topN < 1 || b.topN > 100)) err('scoreboard.topN', 'От 1 до 100');
    if (b.topHighlight !== undefined && (!Number.isInteger(b.topHighlight) || b.topHighlight < 0 || b.topHighlight > 10)) err('scoreboard.topHighlight', 'От 0 до 10');
    if (b.freezeAllowed !== undefined && typeof b.freezeAllowed !== 'boolean') err('scoreboard.freezeAllowed', 'true или false');
  }
  if (c.limits) {
    const l = c.limits;
    if (l.perIpPerMin !== undefined && (!Number.isInteger(l.perIpPerMin) || l.perIpPerMin < 1 || l.perIpPerMin > 1000)) err('limits.perIpPerMin', 'От 1 до 1000');
    if (l.perDevicePerRound !== undefined && l.perDevicePerRound !== 1) err('limits.perDevicePerRound', 'Всегда 1: один бюллетень на устройство (BR-02)');
  }
  for (const [k, shape] of [['channels', ['venue', 'online']], ['sources', ['audience', 'jury']]] as const) {
    if (!c[k]) continue;
    for (const name of shape) {
      const x = c[k][name];
      if (x === undefined) continue;
      if (!isObj(x)) { err(`${k}.${name}`, 'Ожидался объект'); continue; }
      if (x.enabled !== undefined && typeof x.enabled !== 'boolean') err(`${k}.${name}.enabled`, 'true или false');
      if (x.weight !== undefined && (typeof x.weight !== 'number' || x.weight < 0 || x.weight > 100)) err(`${k}.${name}.weight`, 'Число от 0 до 100');
      if (x.minJudges !== undefined && (!Number.isInteger(x.minJudges) || x.minJudges < 3)) err(`${k}.${name}.minJudges`, 'Целое ≥ 3');
    }
  }

  return errors.length ? { ok: false, errors } : { ok: true, config: c };
}

/** Языки события, на которых зрителю не на что ссылаться: перед боем ссылка обязательна (BRQ-44). */
export function missingPrivacy(config: Record<string, any>): string[] {
  const locales: string[] = Array.isArray(config.locales) && config.locales.length ? config.locales : ['ru'];
  return locales.filter((l) => !config.texts?.[l]?.privacyUrl);
}

/** Какие разделы заблокированы при открытом окне (BRQ-03a): scoring.* и features.*, а также связанные с ними. */
export function lockedChanges(prev: Record<string, any>, next: Record<string, any>): string[] {
  return ['scoring', 'features'].filter((k) => canonical(prev[k] ?? null) !== canonical(next[k] ?? null));
}
