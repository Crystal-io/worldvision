import { describe, it, expect } from 'vitest';
import { defaultConfig, lockedChanges, validateEventConfig } from '../src/admin/config.js';
import { checkTransition, type TransitionContext } from '../src/admin/lifecycle.js';

const ok = (raw: unknown) => { const r = validateEventConfig(raw); if (!r.ok) throw new Error(JSON.stringify(r.errors)); return r.config; };
const errs = (raw: unknown) => { const r = validateEventConfig(raw); return r.ok ? [] : r.errors.map((e) => e.path); };

describe('конфигурация события', () => {
  it('пустая конфигурация дополняется умолчаниями и валидна', () => {
    const c = ok({});
    expect(c).toMatchObject({ locales: ['ru'], scoring: { picksPerBallot: 5, scale: [12, 10, 8, 7, 6, 5, 4, 3, 2, 1], allowPartial: false }, voting: { graceSec: 5 }, features: { equalize: false } });
    expect(validateEventConfig(defaultConfig()).ok).toBe(true);
  });
  it('частичный раздел сливается с умолчаниями, а не затирает их', () => {
    const c = ok({ scoring: { picksPerBallot: 3 }, voting: { graceSec: 10 } });
    expect(c.scoring).toMatchObject({ picksPerBallot: 3, allowPartial: false });
    expect(c.scoring.scale).toHaveLength(10);
    expect(c.voting).toMatchObject({ graceSec: 10, windowCloseAt: null });
  });
  it('шкала: не короче числа выборов, не возрастает, целые неотрицательные (BRQ-03a)', () => {
    expect(errs({ scoring: { scale: [5, 3], picksPerBallot: 3 } })).toContain('scoring');
    expect(errs({ scoring: { scale: [1, 2, 3, 4, 5], picksPerBallot: 5 } })).toContain('scoring');
    expect(errs({ scoring: { scale: [5, -1], picksPerBallot: 1 } })).toContain('scoring');
    expect(errs({ scoring: { scale: [5, 1.5], picksPerBallot: 1 } })).toContain('scoring.scale');
    expect(errs({ scoring: { picksPerBallot: 11 } })).toContain('scoring');
    expect(errs({ scoring: { picksPerBallot: 0 } })).toContain('scoring');
    expect(errs({ scoring: { allowPartial: 'yes' } })).toContain('scoring.allowPartial');
  });
  it('неизвестные разделы и настройки отклоняются (опечатки не сохраняются молча)', () => {
    expect(errs({ scorin: {} })).toEqual(['scorin']);
    expect(errs({ scoring: { pickPerBallot: 3 } })).toEqual(['scoring.pickPerBallot']);
    expect(errs('x')).toEqual(['']);
    expect(errs([])).toEqual(['']);
  });
  it('режим «Все вместе»: нужна надпись финала на первом языке; fixed_target требует target', () => {
    expect(errs({ features: { equalize: true } })).toContain('equalize.banner');
    expect(ok({ features: { equalize: true }, equalize: { banner: { ru: 'Все вместе!' } } }).features.equalize).toBe(true);
    expect(errs({ locales: ['en', 'ru'], features: { equalize: true }, equalize: { banner: { ru: 'x' } } })).toContain('equalize.banner');
    expect(errs({ features: { equalize: true }, equalize: { strategy: 'fixed_target', banner: { ru: 'x' } } })).toContain('equalize.target');
    expect(errs({ equalize: { strategy: 'random' } })).toContain('equalize.strategy');
    expect(errs({ equalize: { finaleDurationSec: 2 } })).toContain('equalize.finaleDurationSec');
    expect(errs({ equalize: { banner: { de: 'x' } } })).toContain('equalize.banner'); // язык не из locales
  });
  it('языки и тексты: ссылки на правила и privacy notice — http(s)', () => {
    expect(errs({ locales: [] })).toContain('locales');
    expect(errs({ locales: ['ru', 'ru'] })).toContain('locales');
    expect(errs({ locales: ['russian'] })).toContain('locales');
    expect(ok({ locales: ['ru', 'en'], texts: { ru: { rulesUrl: 'https://x.org/rules', privacyUrl: 'https://x.org/p' } } }).texts.ru.rulesUrl).toBe('https://x.org/rules');
    expect(errs({ texts: { ru: { privacyUrl: 'javascript:alert(1)' } } })).toContain('texts.ru.privacyUrl');
    expect(errs({ texts: { fr: { hint: 'x' } } })).toContain('texts.fr');
  });
  it('границы окна, лимитов, табло, согласований', () => {
    expect(errs({ voting: { graceSec: 61 } })).toContain('voting.graceSec');
    expect(errs({ voting: { windowCloseAt: 'завтра' } })).toContain('voting.windowCloseAt');
    expect(errs({ limits: { perDevicePerRound: 2 } })).toContain('limits.perDevicePerRound');
    expect(errs({ limits: { perIpPerMin: 0 } })).toContain('limits.perIpPerMin');
    expect(errs({ scoreboard: { topN: 0 } })).toContain('scoreboard.topN');
    expect(errs({ sources: { jury: { minJudges: 2 } } })).toContain('sources.jury.minJudges');
    expect(errs({ display: { qrShowVoted: 1 } })).toContain('display.qrShowVoted');
    expect(errs({ quarantine: { requireApprover: 'да' } })).toContain('quarantine.requireApprover');
  });
  it('lockedChanges: только scoring и features', () => {
    const a = ok({});
    expect(lockedChanges(a, ok({ voting: { graceSec: 9 }, locales: ['ru', 'en'], texts: {} }))).toEqual([]);
    expect(lockedChanges(a, ok({ scoring: { picksPerBallot: 3 } }))).toEqual(['scoring']);
    expect(lockedChanges(a, ok({ features: { showVotedCount: false } }))).toEqual(['features']);
    expect(lockedChanges(a, ok({ scoring: { picksPerBallot: 3 }, features: { equalize: true }, equalize: { banner: { ru: 'x' } } }))).toEqual(['scoring', 'features']);
  });
});

describe('жизненный цикл события', () => {
  const ctx = (o: Partial<TransitionContext>): TransitionContext => ({
    from: 'configured', to: 'rehearsal', windowStatus: 'not_open', activeContestants: 12, picksPerBallot: 5, allowPartial: false,
    liveBallots: 0, otherActive: false, confirmed: true, confirmedTwice: false, missingPrivacy: [], ...o,
  });
  const code = (o: Partial<TransitionContext>) => { const v = checkTransition(ctx(o)); return v.ok ? 'ok' : v.code; };

  it('без ссылки на privacy notice в бой нельзя, репетировать можно', () => {
    expect(code({ from: 'rehearsal', to: 'live', confirmedTwice: true, missingPrivacy: ['en'] })).toBe('privacy_url_missing');
    expect(code({ missingPrivacy: ['en'] })).toBe('ok');
  });

  it('допустимые и недопустимые переходы', () => {
    expect(code({})).toBe('ok');
    expect(code({ from: 'draft', to: 'configured' })).toBe('invalid_transition'); // само при сохранении конфигурации
    expect(code({ from: 'draft', to: 'rehearsal' })).toBe('invalid_transition');
    expect(code({ from: 'configured', to: 'live', confirmedTwice: true })).toBe('invalid_transition');
    expect(code({ from: 'finished', to: 'live', confirmedTwice: true })).toBe('invalid_transition');
    expect(code({ from: 'archived', to: 'finished' })).toBe('invalid_transition');
    expect(code({ from: 'finished', to: 'archived' })).toBe('ok');
  });
  it('нужно подтверждение; бой и завершение — двойное', () => {
    expect(code({ confirmed: false })).toBe('confirm_required');
    expect(code({ from: 'rehearsal', to: 'live' })).toBe('confirm_required');
    expect(code({ from: 'rehearsal', to: 'live', confirmedTwice: true })).toBe('ok');
    expect(code({ from: 'live', to: 'finished', windowStatus: 'closed' })).toBe('confirm_required');
    expect(code({ from: 'live', to: 'finished', windowStatus: 'closed', confirmedTwice: true })).toBe('ok');
  });
  it('участников должно хватить на выбор зрителя', () => {
    expect(code({ activeContestants: 4 })).toBe('not_enough_contestants');
    expect(code({ activeContestants: 4, picksPerBallot: 3 })).toBe('ok');
    expect(code({ activeContestants: 1, allowPartial: true })).toBe('ok');
    expect(code({ activeContestants: 0, allowPartial: true })).toBe('not_enough_contestants');
  });
  it('одно активное событие за раз', () => {
    expect(code({ otherActive: true })).toBe('another_event_active');
    expect(code({ from: 'rehearsal', to: 'live', confirmedTwice: true, otherActive: true })).toBe('another_event_active');
  });
  it('в бой после закрытого репетиционного окна — новый раунд (D-28)', () => {
    expect(checkTransition(ctx({ from: 'rehearsal', to: 'live', confirmedTwice: true, windowStatus: 'closed' }))).toEqual({ ok: true, needsNewRound: true });
    expect(checkTransition(ctx({ from: 'rehearsal', to: 'live', confirmedTwice: true, windowStatus: 'open' }))).toEqual({ ok: true, needsNewRound: true });
    expect(checkTransition(ctx({ from: 'rehearsal', to: 'live', confirmedTwice: true }))).toEqual({ ok: true, needsNewRound: false });
  });
  it('завершить можно только при закрытом окне; откат из боя — пока нет боевых бюллетеней', () => {
    expect(code({ from: 'live', to: 'finished', windowStatus: 'open', confirmedTwice: true })).toBe('window_not_closed');
    expect(code({ from: 'live', to: 'rehearsal', liveBallots: 3 })).toBe('has_live_ballots');
    expect(code({ from: 'live', to: 'rehearsal', liveBallots: 0 })).toBe('ok');
    expect(code({ from: 'rehearsal', to: 'configured', windowStatus: 'open' })).toBe('window_open');
    expect(code({ from: 'rehearsal', to: 'configured' })).toBe('ok');
  });
});
