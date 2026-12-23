const ru = {
  loading: 'Загрузка…',
  loadError: 'Не удалось загрузить. Проверьте связь.',
  retry: 'Повторить',
  noEvent: 'Сейчас нет активного события',
  notOpenTitle: 'Голосование ещё не началось',
  notOpenText: 'Откройте эту страницу снова, когда ведущий объявит голосование.',
  closedTitle: 'Голосование завершено',
  closedText: 'Приём голосов закрыт. Спасибо, что были с нами!',
  pickHint: 'Выберите {n} любимых и расставьте по местам',
  pickHintPartial: 'Выберите до {n} любимых и расставьте по местам',
  yourTop: 'Ваш выбор',
  empty: 'Пока никого. Нажмите «Выбрать» у участника.',
  search: 'Поиск по имени или стране',
  allCountries: 'Все страны',
  choose: 'Выбрать',
  chosen: 'Выбран',
  remove: 'Убрать',
  up: 'Выше',
  down: 'Ниже',
  noMatches: 'Никого не нашли',
  review: 'Проверить ({k}/{n})',
  reviewTitle: 'Проверьте бюллетень',
  back: 'Назад',
  send: 'Отправить голос',
  sending: 'Отправляем…',
  retrying: 'Нет связи, повторяем (попытка {k})…',
  points: '{p} б.',
  place: 'Место {k}',
  privacy: 'Как мы обрабатываем данные',
  rules: 'Правила голосования',
  thanksTitle: 'Спасибо, голос принят!',
  thanksCount: 'Проголосовало: {n}',
  alreadyTitle: 'Вы уже проголосовали',
  alreadyText: 'С одного устройства можно проголосовать один раз.',
  participant: 'Участник {code}',
  errNetwork: 'Нет связи. Ваш выбор сохранён — нажмите «Повторить».',
  errChallenge: 'Не удалось пройти проверку. Нажмите «Повторить».',
  errRate: 'Слишком много попыток. Подождите немного и повторите.',
  errInvalid: 'Бюллетень не принят. Проверьте выбор и попробуйте снова.',
  errUnknown: 'Что-то пошло не так. Попробуйте ещё раз.',
  language: 'Язык',
};

const en: typeof ru = {
  loading: 'Loading…',
  loadError: "Couldn't load. Check your connection.",
  retry: 'Retry',
  noEvent: 'No active event right now',
  notOpenTitle: "Voting hasn't started yet",
  notOpenText: 'Open this page again when the host announces voting.',
  closedTitle: 'Voting is over',
  closedText: 'Voting is closed. Thanks for being with us!',
  pickHint: 'Pick your {n} favourites and rank them',
  pickHintPartial: 'Pick up to {n} favourites and rank them',
  yourTop: 'Your picks',
  empty: 'Nobody yet. Tap “Pick” on a performer.',
  search: 'Search by name or country',
  allCountries: 'All countries',
  choose: 'Pick',
  chosen: 'Picked',
  remove: 'Remove',
  up: 'Move up',
  down: 'Move down',
  noMatches: 'Nobody found',
  review: 'Review ({k}/{n})',
  reviewTitle: 'Check your ballot',
  back: 'Back',
  send: 'Send my vote',
  sending: 'Sending…',
  retrying: 'No connection, retrying (attempt {k})…',
  points: '{p} pts',
  place: 'Place {k}',
  privacy: 'How we handle data',
  rules: 'Voting rules',
  thanksTitle: 'Thank you, your vote is in!',
  thanksCount: 'Votes so far: {n}',
  alreadyTitle: "You've already voted",
  alreadyText: 'You can vote once per device.',
  participant: 'Performer {code}',
  errNetwork: 'No connection. Your picks are saved — tap Retry.',
  errChallenge: "Couldn't pass the check. Tap Retry.",
  errRate: 'Too many attempts. Wait a bit and retry.',
  errInvalid: "Ballot wasn't accepted. Check your picks and try again.",
  errUnknown: 'Something went wrong. Please try again.',
  language: 'Language',
};

export type Key = keyof typeof ru;
export const dictionaries: Record<string, typeof ru> = { ru, en };
export const supported = Object.keys(dictionaries);

/** Выбор языка: ручной выбор → язык браузера → первая локаль события → ru. */
export function chooseLang(saved: string | null, navigatorLangs: readonly string[], eventLocales?: string[]): string {
  const allowed = eventLocales?.length ? supported.filter((l) => eventLocales.includes(l)) : supported;
  const pool = allowed.length ? allowed : supported;
  if (saved && pool.includes(saved)) return saved;
  for (const l of navigatorLangs) {
    const base = l.toLowerCase().split('-')[0]!;
    if (pool.includes(base)) return base;
  }
  return pool[0]!;
}

export function translate(lang: string, key: Key, params: Record<string, string | number> = {}): string {
  const s = (dictionaries[lang] ?? ru)[key];
  return s.replace(/\{(\w+)\}/g, (_, k: string) => String(params[k] ?? ''));
}
