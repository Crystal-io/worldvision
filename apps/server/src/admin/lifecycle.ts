export type EventStatus = 'draft' | 'configured' | 'rehearsal' | 'live' | 'finished' | 'archived';
export const STATUSES: readonly EventStatus[] = ['draft', 'configured', 'rehearsal', 'live', 'finished', 'archived'];

/** Допустимые ручные переходы (UC §4.1). draft→configured происходит сам при первом сохранении конфигурации. */
const NEXT: Record<EventStatus, readonly EventStatus[]> = {
  draft: [],
  configured: ['rehearsal'],
  rehearsal: ['live', 'configured'],
  live: ['finished', 'rehearsal'],
  finished: ['archived'],
  archived: [],
};

export interface TransitionContext {
  from: EventStatus;
  to: EventStatus;
  windowStatus: 'not_open' | 'open' | 'closed';
  activeContestants: number;
  picksPerBallot: number;
  allowPartial: boolean;
  /** Боевые (не тестовые) бюллетени в базе. */
  liveBallots: number;
  /** Другое событие уже идёт (rehearsal/live). */
  otherActive: boolean;
  confirmed: boolean;
  confirmedTwice: boolean;
  /** Языки без ссылки на privacy notice. */
  missingPrivacy: string[];
}

export type TransitionVerdict = { ok: true; needsNewRound: boolean } | { ok: false; code: string; message: string };

const no = (code: string, message: string): TransitionVerdict => ({ ok: false, code, message });

export function checkTransition(c: TransitionContext): TransitionVerdict {
  if (!NEXT[c.from].includes(c.to)) return no('invalid_transition', `Из статуса «${c.from}» в «${c.to}» перейти нельзя`);
  if (!c.confirmed) return no('confirm_required', 'Нужно подтверждение');
  const toActive = c.to === 'rehearsal' || c.to === 'live';

  if (toActive && c.from !== 'live') {
    const need = c.allowPartial ? 1 : c.picksPerBallot;
    if (c.activeContestants < need) return no('not_enough_contestants', `Участников ${c.activeContestants}, а зритель выбирает ${c.picksPerBallot}: нужно минимум ${need}`);
    if (c.otherActive) return no('another_event_active', 'Другое событие уже в репетиции или идёт: сначала завершите его');
  }
  if (c.to === 'live') {
    if (c.missingPrivacy.length) return no('privacy_url_missing', `Нет ссылки на privacy notice для языков: ${c.missingPrivacy.join(', ')}. Заполните её в настройках события`);
    if (!c.confirmedTwice) return no('confirm_required', 'Запуск боевого события требует двойного подтверждения');
    // репетиционное окно уже могло быть открыто и закрыто: для боя понадобится новый раунд (закрытое окно не переоткрывается, D-28)
    return { ok: true, needsNewRound: c.windowStatus !== 'not_open' };
  }
  if (c.to === 'finished') {
    if (c.windowStatus !== 'closed') return no('window_not_closed', 'Завершить можно только после закрытия окна голосования');
    if (!c.confirmedTwice) return no('confirm_required', 'Завершение события требует двойного подтверждения');
  }
  if (c.from === 'live' && c.to === 'rehearsal' && c.liveBallots > 0) {
    return no('has_live_ballots', `Откат в репетицию невозможен: уже есть боевые бюллетени (${c.liveBallots})`);
  }
  if ((c.to === 'rehearsal' || c.to === 'configured') && c.windowStatus === 'open') return no('window_open', 'Сначала закройте окно голосования');
  return { ok: true, needsNewRound: false };
}
