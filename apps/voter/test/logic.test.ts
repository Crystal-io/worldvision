import { describe, it, expect } from 'vitest';
import { canReview, countries, filterContestants, flagEmoji, initialPicks, movePick, togglePick } from '../src/logic.js';
import { chooseLang, translate } from '../src/i18n.js';
import { getDeviceId, loadDraft, saveDraft, type KV } from '../src/storage.js';
import type { Contestant, EventPublic } from '../src/types.js';

const mk = (code: string, country: string, name: string | null): Contestant => ({ code, country, name, photoUrl: null, order: 1 });
const list = [mk('AA', 'FR', 'Ася'), mk('BB', 'DE', 'Ёлка'), mk('CC', 'IT', null), mk('DD', 'FR', 'Жан')];
const ev = (over: Partial<EventPublic> = {}): EventPublic => ({
  eventId: 'e', window: { status: 'open', opensAt: null, closesAt: null, graceSec: 5 },
  scoring: { scale: [12, 10, 8, 7, 6], picksPerBallot: 5, allowPartial: false }, preselect: null, voted: false, contestants: list, ...over,
});
const memKV = (): KV & { data: Map<string, string> } => {
  const data = new Map<string, string>();
  return { data, getItem: (k) => data.get(k) ?? null, setItem: (k, v) => void data.set(k, v), removeItem: (k) => void data.delete(k) };
};

describe('выбор', () => {
  it('добавляет, убирает, не превышает N', () => {
    expect(togglePick(['AA'], 'BB', 3)).toEqual(['AA', 'BB']);
    expect(togglePick(['AA', 'BB'], 'AA', 3)).toEqual(['BB']);
    expect(togglePick(['AA', 'BB', 'CC'], 'DD', 3)).toEqual(['AA', 'BB', 'CC']);
  });
  it('перестановка кнопками, границы не ломают', () => {
    expect(movePick(['A', 'B', 'C'], 'B', -1)).toEqual(['B', 'A', 'C']);
    expect(movePick(['A', 'B', 'C'], 'A', -1)).toEqual(['A', 'B', 'C']);
    expect(movePick(['A', 'B', 'C'], 'C', 1)).toEqual(['A', 'B', 'C']);
    expect(movePick(['A'], 'X', 1)).toEqual(['A']);
  });
  it('canReview: ровно N или 1..N при allowPartial (D-23)', () => {
    const s = ev().scoring;
    expect(canReview(['a', 'b', 'c', 'd'], s)).toBe(false);
    expect(canReview(['a', 'b', 'c', 'd', 'e'], s)).toBe(true);
    expect(canReview(['a'], { ...s, allowPartial: true })).toBe(true);
    expect(canReview([], { ...s, allowPartial: true })).toBe(false);
  });
});

describe('initialPicks (US-102)', () => {
  it('предвыбранный — на первом месте', () => expect(initialPicks(ev({ preselect: 'CC' }), ['AA'])).toEqual(['CC', 'AA']));
  it('черновик чистится от неизвестных и дублей', () => expect(initialPicks(ev(), ['ZZ', 'AA', 'AA', 'BB'])).toEqual(['AA', 'BB']));
  it('предвыбор уже в списке не дублируется; неизвестный игнорируется', () => {
    expect(initialPicks(ev({ preselect: 'AA' }), ['BB', 'AA'])).toEqual(['BB', 'AA']);
    expect(initialPicks(ev({ preselect: 'ZZ' }), null)).toEqual([]);
  });
  it('не больше N', () => expect(initialPicks(ev({ preselect: 'DD', scoring: { ...ev().scoring, picksPerBallot: 2 } }), ['AA', 'BB'])).toEqual(['DD', 'AA']));
});

describe('поиск (US-103)', () => {
  it('по имени без учёта регистра и ё/е-диакритики, по стране, по коду', () => {
    expect(filterContestants(list, 'ася', '').map((c) => c.code)).toEqual(['AA']);
    expect(filterContestants(list, 'елка', '').map((c) => c.code)).toEqual(['BB']);
    expect(filterContestants(list, 'it', '').map((c) => c.code)).toEqual(['CC']);
    expect(filterContestants(list, 'cc', '').map((c) => c.code)).toEqual(['CC']);
  });
  it('фильтр по стране и список стран', () => {
    expect(filterContestants(list, '', 'FR').map((c) => c.code)).toEqual(['AA', 'DD']);
    expect(countries(list)).toEqual(['DE', 'FR', 'IT']);
  });
  it('флаг-эмодзи', () => {
    expect(flagEmoji('FR')).toBe('🇫🇷');
    expect(flagEmoji('xx1')).toBe('');
  });
});

describe('язык и хранилище', () => {
  it('chooseLang: ручной выбор > браузер > первая из доступных', () => {
    expect(chooseLang('en', ['ru-RU'])).toBe('en');
    expect(chooseLang(null, ['en-GB'])).toBe('en');
    expect(chooseLang(null, ['de'])).toBe('ru');
    expect(chooseLang('en', ['ru'], ['ru'])).toBe('ru'); // событие поддерживает только ru
  });
  it('translate подставляет параметры', () => expect(translate('ru', 'review', { k: 3, n: 5 })).toBe('Проверить (3/5)'));
  it('deviceId создаётся один раз', () => {
    const kv = memKV();
    const a = getDeviceId(kv);
    expect(a.length).toBeGreaterThanOrEqual(8);
    expect(getDeviceId(kv)).toBe(a);
  });
  it('черновик переживает перезагрузку, чужое событие и мусор игнорируются', () => {
    const kv = memKV();
    saveDraft(kv, { eventId: 'e', picks: ['AA'], voteId: 'v', sentAt: 't' });
    expect(loadDraft(kv, 'e')).toMatchObject({ voteId: 'v', picks: ['AA'] });
    expect(loadDraft(kv, 'other')).toBeNull();
    kv.setItem('wv.draft.bad', '{oops');
    expect(loadDraft(kv, 'bad')).toBeNull();
  });
});
