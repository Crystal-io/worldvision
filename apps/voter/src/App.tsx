import { useCallback, useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { fetchEvent, postBallot } from './api.js';
import { chooseLang, translate, type Key } from './i18n.js';
import { canReview, countries, filterContestants, flagEmoji, initialPicks, movePick, togglePick } from './logic.js';
import { getDeviceId, loadDraft, saveDraft, uuid, type Draft } from './storage.js';
import { DEFAULT_DELAYS, sendWithRetry } from './submit.js';
import { getToken } from './turnstile.js';
import type { Contestant, EventPublic } from './types.js';

type Load = 'loading' | 'error' | 'noevent' | 'ready';
type Screen = 'select' | 'review';

const POLL_MS = 10_000;
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export function App() {
  const deviceId = useMemo(() => getDeviceId(localStorage), []);
  const code = useMemo(() => new URLSearchParams(location.search).get('c'), []);
  const [lang, setLang] = useState(() => chooseLang(localStorage.getItem('wv.lang'), navigator.languages ?? [navigator.language]));
  const t = useCallback((k: Key, p?: Record<string, string | number>) => translate(lang, k, p), [lang]);

  const [load, setLoad] = useState<Load>('loading');
  const [ev, setEv] = useState<EventPublic | null>(null);
  const [picks, setPicks] = useState<string[]>([]);
  const [screen, setScreen] = useState<Screen>('select');
  const [done, setDone] = useState<{ votedCount: number | null } | null>(null);
  const [sending, setSending] = useState(false);
  const [attempt, setAttempt] = useState(1);
  const [error, setError] = useState<Key | null>(null);
  const [query, setQuery] = useState('');
  const [country, setCountry] = useState('');
  const draft = useRef<Draft | null>(null);
  const inited = useRef(false);
  // Фокус после смены экрана (WCAG 2.4.3): без него после отправки голоса или перехода
  // «Проверить» → «Назад» фокус остаётся на удалённой из DOM кнопке, и читалка экрана молчит.
  const mainRef = useRef<HTMLElement>(null);

  const refresh = useCallback(async () => {
    try {
      const e = await fetchEvent(deviceId, code, lang);
      if (!e) { setEv(null); setLoad('noevent'); return; }
      setEv(e);
      setLoad('ready');
      if (!inited.current) {
        inited.current = true;
        const d = loadDraft(localStorage, e.eventId);
        draft.current = d ?? { eventId: e.eventId, picks: [] };
        setPicks(initialPicks(e, d?.picks ?? null));
        if (d?.done) setDone(d.done);
        setLang((cur) => chooseLang(localStorage.getItem('wv.lang'), navigator.languages ?? [navigator.language], e.locales) || cur);
      }
    } catch {
      setLoad((cur) => (cur === 'ready' ? cur : 'error'));
    }
  }, [deviceId, code, lang]);

  useEffect(() => { void refresh(); }, [refresh]);
  useEffect(() => {
    const id = setInterval(() => { if (document.visibilityState === 'visible') void refresh(); }, POLL_MS);
    return () => clearInterval(id);
  }, [refresh]);

  useEffect(() => {
    document.documentElement.lang = lang;
  }, [lang]);

  const viewKey = load !== 'ready' ? load
    : done ? 'done'
    : ev?.voted ? 'voted'
    : ev?.window.status === 'not_open' && !sending ? 'notopen'
    : ev?.window.status === 'closed' && !sending && !error ? 'closed'
    : screen;
  useEffect(() => { mainRef.current?.focus({ preventScroll: true }); }, [viewKey]);

  const persist = (patch: Partial<Draft>) => {
    if (!ev) return;
    draft.current = { ...(draft.current ?? { eventId: ev.eventId, picks: [] }), eventId: ev.eventId, ...patch };
    saveDraft(localStorage, draft.current);
  };
  const setPicksSaved = (p: string[]) => { setPicks(p); persist({ picks: p }); };

  const submit = async () => {
    if (!ev || sending) return;
    setError(null);
    setSending(true);
    setAttempt(1);
    // voteId и sentAt фиксируются один раз и переживают перезагрузку (US-109)
    const voteId = draft.current?.voteId ?? uuid();
    const sentAt = draft.current?.sentAt ?? new Date().toISOString();
    persist({ picks, voteId, sentAt });
    const out = await sendWithRetry(
      async () => postBallot({ deviceId, token: await getToken(), voteId, sentAt, codes: picks }),
      { delaysMs: DEFAULT_DELAYS, sleep, onAttempt: setAttempt },
    );
    setSending(false);
    if (out.kind === 'ok') {
      const d = { votedCount: out.votedCount };
      persist({ done: d });
      setDone(d);
      return;
    }
    if (out.kind === 'network') return setError('errNetwork');
    if (out.code === 'already_voted') { setEv({ ...ev, voted: true }); return; }
    if (out.code === 'window_closed' || out.code === 'window_not_open') { await refresh(); return; }
    if (out.code === 'challenge_failed') return setError('errChallenge');
    if (out.code === 'rate_limited') return setError('errRate');
    if (out.code === 'invalid_ballot' || out.code === 'validation') return setError('errInvalid');
    setError('errUnknown');
  };

  const changeLang = (l: string) => { localStorage.setItem('wv.lang', l); setLang(l); };
  const header = (
    <header class="top">
      <h1>{ev?.name ?? 'WorldVision'}</h1>
      <select aria-label={t('language')} value={lang} onChange={(e) => changeLang((e.target as HTMLSelectElement).value)}>
        <option value="ru">RU</option>
        <option value="en">EN</option>
      </select>
    </header>
  );

  if (load === 'loading') return <main ref={mainRef} tabIndex={-1}>{header}<p class="msg" role="status">{t('loading')}</p></main>;
  if (load === 'error') return <main ref={mainRef} tabIndex={-1}>{header}<p class="msg" role="alert">{t('loadError')}</p><button class="primary" onClick={() => void refresh()}>{t('retry')}</button></main>;
  if (load === 'noevent' || !ev) return <main ref={mainRef} tabIndex={-1}>{header}<p class="msg">{t('noEvent')}</p></main>;

  if (done) {
    return (
      <main ref={mainRef} tabIndex={-1}>{header}
        <section class="state" role="status">
          <div class="big" aria-hidden="true">🎉</div>
          <h2>{t('thanksTitle')}</h2>
          {done.votedCount !== null && <p>{t('thanksCount', { n: done.votedCount })}</p>}
        </section>
      </main>
    );
  }
  if (ev.voted) {
    return <main ref={mainRef} tabIndex={-1}>{header}<section class="state" role="status"><div class="big" aria-hidden="true">✅</div><h2>{t('alreadyTitle')}</h2><p>{t('alreadyText')}</p></section></main>;
  }
  if (ev.window.status === 'not_open' && !sending) {
    return <main ref={mainRef} tabIndex={-1}>{header}<section class="state" role="status"><div class="big" aria-hidden="true">⏳</div><h2>{t('notOpenTitle')}</h2><p>{t('notOpenText')}</p></section></main>;
  }
  if (ev.window.status === 'closed' && !sending && !error) {
    return <main ref={mainRef} tabIndex={-1}>{header}<section class="state" role="status"><div class="big" aria-hidden="true">🏁</div><h2>{t('closedTitle')}</h2><p>{t('closedText')}</p></section></main>;
  }

  const sc = ev.scoring;
  const byCode = new Map(ev.contestants.map((c) => [c.code, c]));
  const label = (c: Contestant) => c.name ?? t('participant', { code: c.code });

  if (screen === 'review') {
    return (
      <main ref={mainRef} tabIndex={-1}>{header}
        <h2>{t('reviewTitle')}</h2>
        <ol class="picks">
          {picks.map((c, i) => {
            const p = byCode.get(c)!;
            return (
              <li key={c}>
                <span class="place">{t('place', { k: i + 1 })}</span>
                <Avatar c={p} label={label(p)} />
                <span class="who">{flagEmoji(p.country)} {label(p)}</span>
                <span class="pts">{t('points', { p: sc.scale[i] ?? 0 })}</span>
              </li>
            );
          })}
        </ol>
        <p class="links">
          {ev.texts?.privacyUrl && <a href={ev.texts.privacyUrl} target="_blank" rel="noopener">{t('privacy')}</a>}
          {ev.texts?.privacyUrl && ev.texts.rulesUrl && ' · '}
          {ev.texts?.rulesUrl && <><a href={ev.texts.rulesUrl} target="_blank" rel="noopener">{t('rules')}</a></>}
        </p>
        <p class="msg" role="status" aria-live="polite">
          {sending ? (attempt > 1 ? t('retrying', { k: attempt }) : t('sending')) : ''}
        </p>
        {error && <p class="msg err" role="alert">{t(error)}</p>}
        <div class="bar">
          <button disabled={sending} onClick={() => setScreen('select')}>{t('back')}</button>
          <button class="primary" disabled={sending} onClick={() => void submit()}>
            {sending ? t('sending') : error ? t('retry') : t('send')}
          </button>
        </div>
      </main>
    );
  }

  const list = filterContestants(ev.contestants, query, country);
  const max = sc.picksPerBallot;
  return (
    <main class="has-bar" ref={mainRef} tabIndex={-1}>{header}
      <p class="hint">{t(sc.allowPartial ? 'pickHintPartial' : 'pickHint', { n: max })}</p>

      <section aria-label={t('yourTop')} class="pinned">
        <h2>{t('yourTop')} <small>{picks.length}/{max}</small></h2>
        {picks.length === 0 ? <p class="empty">{t('empty')}</p> : (
          <ol class="picks">
            {picks.map((c, i) => {
              const p = byCode.get(c)!;
              return (
                <li key={c}>
                  <span class="place">{i + 1}</span>
                  <Avatar c={p} label={label(p)} />
                  <span class="who">{flagEmoji(p.country)} {label(p)}</span>
                  <span class="pts">{t('points', { p: sc.scale[i] ?? 0 })}</span>
                  <span class="ctrl">
                    <button class="icon" aria-label={`${t('up')}: ${label(p)}`} disabled={i === 0} onClick={() => setPicksSaved(movePick(picks, c, -1))}>↑</button>
                    <button class="icon" aria-label={`${t('down')}: ${label(p)}`} disabled={i === picks.length - 1} onClick={() => setPicksSaved(movePick(picks, c, 1))}>↓</button>
                    <button class="icon" aria-label={`${t('remove')}: ${label(p)}`} onClick={() => setPicksSaved(togglePick(picks, c, max))}>✕</button>
                  </span>
                </li>
              );
            })}
          </ol>
        )}
      </section>

      <div class="filters">
        <input type="search" placeholder={t('search')} aria-label={t('search')} value={query} onInput={(e) => setQuery((e.target as HTMLInputElement).value)} />
        <select aria-label={t('allCountries')} value={country} onChange={(e) => setCountry((e.target as HTMLSelectElement).value)}>
          <option value="">{t('allCountries')}</option>
          {countries(ev.contestants).map((c) => <option key={c} value={c}>{flagEmoji(c)} {c}</option>)}
        </select>
      </div>

      <ul class="all">
        {list.length === 0 && <li class="empty">{t('noMatches')}</li>}
        {list.map((c) => {
          const on = picks.includes(c.code);
          const full = !on && picks.length >= max;
          return (
            <li key={c.code} class={on ? 'on' : ''}>
              <Avatar c={c} label={label(c)} />
              <span class="who">{flagEmoji(c.country)} {label(c)}</span>
              <button class={on ? 'chosen' : ''} aria-pressed={on} disabled={full}
                onClick={() => setPicksSaved(togglePick(picks, c.code, max))}>{on ? t('chosen') : t('choose')}</button>
            </li>
          );
        })}
      </ul>

      <div class="bar fixed">
        <button class="primary wide" disabled={!canReview(picks, sc)} onClick={() => setScreen('review')}>
          {t('review', { k: picks.length, n: max })}
        </button>
      </div>
    </main>
  );
}

function Avatar({ c, label }: { c: Contestant; label: string }) {
  return c.photoUrl
    ? <img class="avatar" src={c.photoUrl} alt="" loading="lazy" width="44" height="44" />
    : <span class="avatar ph" aria-hidden="true">{label.slice(0, 1).toUpperCase()}</span>;
}
