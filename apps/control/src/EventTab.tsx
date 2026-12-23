import { useCallback, useEffect, useState } from 'preact/hooks';
import * as api from './api';
import { ConfirmBox, type Confirm } from './Confirm';
import { STATUS_LABEL, configLock, getPath, parseLocales, parseNumbers, setPath, statusActions } from './logic';
import type { ApiResult, ConfigVersion, EventDetail, EventSummary } from './types';

type Report = (r: ApiResult<unknown>) => void;
const val = (e: Event) => (e.target as HTMLInputElement).value;

function Field({ label, children, hint, error }: { label: string; children: preact.ComponentChildren; hint?: string; error?: string }) {
  return (
    <label class={`fld${error ? ' bad' : ''}`}>
      <span>{label}</span>
      {children}
      {error ? <em class="e">{error}</em> : hint && <em>{hint}</em>}
    </label>
  );
}

export function EventTab({ eventId, setEventId, report }: { eventId: string | null; setEventId: (id: string) => void; report: Report }) {
  const [list, setList] = useState<EventSummary[]>([]);
  const [ev, setEv] = useState<EventDetail | null>(null);
  const [draft, setDraft] = useState<Record<string, any> | null>(null);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [versions, setVersions] = useState<ConfigVersion[]>([]);
  const [newName, setNewName] = useState('');
  const [name, setName] = useState('');
  const [json, setJson] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<Confirm | null>(null);
  const [scale, setScale] = useState('');
  const [locales, setLocales] = useState('');
  const [note, setNote] = useState<string | null>(null);

  const loadList = useCallback(async () => {
    const r = await api.eventsList();
    if (!r.ok) { report(r); return; }
    setList(r.data.items);
    if (!eventId && r.data.workingEventId) setEventId(r.data.workingEventId);
  }, [eventId]);
  useEffect(() => { loadList(); }, [loadList]);

  const loadEvent = useCallback(async () => {
    if (!eventId) { setEv(null); return; }
    const [e, v] = await Promise.all([api.eventGet(eventId), api.eventVersions(eventId)]);
    if (!e.ok) { report(e); return; }
    setEv(e.data); setDraft(structuredClone(e.data.config)); setName(e.data.name); setErrors({}); setJson(null);
    setScale((e.data.config.scoring?.scale ?? []).join(', ')); setLocales((e.data.config.locales ?? []).join(', '));
    if (v.ok) setVersions(v.data.items);
  }, [eventId]);
  useEffect(() => { loadEvent(); }, [loadEvent]);

  const set = (path: string, value: unknown) => setDraft((d) => (d ? setPath(d, path, value) : d));
  const lock = ev ? configLock(ev) : null;
  const frozen = lock === 'frozen';
  const coreLocked = lock !== null; // scoring.* и features.* (BRQ-03a)
  const lang = draft?.locales?.[0] ?? 'ru';

  const save = async () => {
    if (!ev || !draft) return;
    const r = await api.eventSaveConfig(ev.id, ev.configVersion, draft);
    if (r.ok) { setNote(`Сохранено: версия ${r.data.version}`); report(r); await loadEvent(); loadList(); return; }
    setNote(null);
    setErrors(Object.fromEntries((r.errors ?? []).map((e) => [e.path, e.message])));
    report(r.errors ? { ...r, message: 'Конфигурация не прошла проверку: исправьте отмеченные поля' } : r);
    if (r.code === 'version_conflict') loadEvent();
  };

  const create = async () => {
    const r = await api.eventCreate(newName.trim());
    report(r);
    if (r.ok) { setNewName(''); setEventId(r.data.id); loadList(); }
  };

  const e = (p: string) => errors[p];
  const numInput = (path: string, label: string, opts: { disabled?: boolean; hint?: string } = {}) => (
    <Field label={label} hint={opts.hint} error={e(path)}>
      <input class="num" inputMode="numeric" disabled={frozen || opts.disabled} value={String(getPath(draft, path) ?? '')} onInput={(x) => set(path, val(x) === '' ? null : Number(val(x).replace(/\D/g, '')))} />
    </Field>
  );
  const check = (path: string, label: string, disabled = false) => (
    <label class="chk"><input type="checkbox" disabled={frozen || disabled} checked={getPath(draft, path) === true} onChange={() => set(path, getPath(draft, path) !== true)} /> {label}{e(path) && <em class="e"> — {e(path)}</em>}</label>
  );

  return (
    <>
      <section class="panel">
        <h2>События</h2>
        <div class="actions wrap-btn">
          <select value={eventId ?? ''} onChange={(x) => setEventId(val(x))}>
            {list.map((x) => <option key={x.id} value={x.id}>{x.name} · {STATUS_LABEL[x.status]}</option>)}
            {list.length === 0 && <option value="">Событий пока нет</option>}
          </select>
          <input class="grow" placeholder="Название нового события" value={newName} onInput={(x) => setNewName(val(x))} />
          <button class="on" disabled={!newName.trim()} onClick={create}>Создать</button>
        </div>
        {list.length === 0 && <p class="hint">Создайте первое событие: оно появится черновиком с настройками по умолчанию.</p>}
      </section>

      {ev && draft && (
        <>
          <section class="panel">
            <h2>Статус</h2>
            <div class="actions wrap-btn">
              <span class={`badge st-${ev.status}`}>{STATUS_LABEL[ev.status]}</span>
              <span class="hint">версия настроек {ev.configVersion} · участников {ev.activeContestants} · боевых бюллетеней {ev.liveBallots}</span>
              <span class="grow" />
              {statusActions(ev.status).map((a) => (
                <button key={a.to} class={a.danger ? 'danger' : ''} onClick={() => setConfirm({
                  title: `${a.label}?`, text: a.text, steps: a.steps,
                  run: () => api.eventStatus(ev.id, a.to, a.steps === 2),
                })}>{a.label}</button>
              ))}
            </div>
            {ev.status === 'draft' && <p class="hint">Сохраните настройки (кнопка внизу), и событие станет «настроено»: тогда можно запускать репетицию.</p>}
            <div class="actions">
              <input class="grow" value={name} disabled={frozen} onInput={(x) => setName(val(x))} />
              <button disabled={frozen || name.trim() === ev.name || !name.trim()} onClick={async () => { const r = await api.eventRename(ev.id, name.trim()); report(r); if (r.ok) { loadEvent(); loadList(); } }}>Переименовать</button>
            </div>
          </section>

          {lock && <div class="err">{frozen ? 'Событие завершено: настройки заморожены.' : 'Идёт голосование: шкала, число выборов и режим (scoring, features) заблокированы. Остальное можно править.'}</div>}

          <div class="grid">
            <section class="panel">
              <h2>Голосование</h2>
              <Field label="Шкала баллов по местам" hint="Не возрастает; не короче числа выборов" error={e('scoring.scale') ?? e('scoring')}>
                <input disabled={frozen || coreLocked} value={scale} onInput={(x) => { setScale(val(x)); const n = parseNumbers(val(x)); if (n) set('scoring.scale', n); }} />
              </Field>
              {numInput('scoring.picksPerBallot', 'Сколько участников выбирает зритель', { disabled: coreLocked, hint: 'От 1 до 10' })}
              {check('scoring.allowPartial', 'Можно выбрать меньше, чем положено', coreLocked)}
              {numInput('voting.graceSec', 'Допуск после закрытия окна, с', { hint: 'От 0 до 60' })}
              {check('features.showVotedCount', 'Зритель видит, сколько человек проголосовало', coreLocked)}
              {check('display.qrShowVoted', 'Показывать «проголосовало N» на экране QR')}
              {check('quarantine.requireApprover', 'Карантин бюллетеней только со вторым подтверждающим')}
            </section>

            <section class="panel">
              <h2>Режим «Все вместе»</h2>
              {check('features.equalize', 'Включить выравнивание счёта в финале', coreLocked)}
              <Field label="Стратегия" error={e('equalize.strategy')}>
                <select disabled={frozen} value={getPath(draft, 'equalize.strategy')} onChange={(x) => set('equalize.strategy', val(x))}>
                  <option value="converge_to_max">к максимуму</option><option value="converge_to_mean">к среднему</option><option value="fixed_target">к заданному числу</option>
                </select>
              </Field>
              {numInput('equalize.finaleDurationSec', 'Длительность финала, с', { hint: 'От 5 до 300' })}
              {numInput('equalize.target', 'Заданное число (target)', { hint: 'Только для «к заданному числу»; пусто — считает система' })}
              <Field label={`Надпись финала (${lang})`} error={e('equalize.banner')}>
                <input disabled={frozen} value={getPath(draft, `equalize.banner.${lang}`) ?? ''} onInput={(x) => set(`equalize.banner.${lang}`, val(x))} />
              </Field>
            </section>

            <section class="panel">
              <h2>Языки и тексты</h2>
              <Field label="Языки (первый — основной)" hint="Через запятую: ru, en" error={e('locales')}>
                <input disabled={frozen} value={locales} onInput={(x) => { setLocales(val(x)); set('locales', parseLocales(val(x))); }} />
              </Field>
              <Field label={`Ссылка на правила конкурса (${lang})`} error={e(`texts.${lang}.rulesUrl`)}>
                <input disabled={frozen} placeholder="https://…" value={getPath(draft, `texts.${lang}.rulesUrl`) ?? ''} onInput={(x) => set(`texts.${lang}.rulesUrl`, val(x))} />
              </Field>
              <Field label={`Ссылка на privacy notice (${lang})`} error={e(`texts.${lang}.privacyUrl`)}>
                <input disabled={frozen} placeholder="https://…" value={getPath(draft, `texts.${lang}.privacyUrl`) ?? ''} onInput={(x) => set(`texts.${lang}.privacyUrl`, val(x))} />
              </Field>
            </section>
          </div>

          {Object.keys(errors).length > 0 && (
            <div class="err">{Object.entries(errors).map(([p, m]) => <div key={p}><code>{p || 'конфигурация'}</code>: {m}</div>)}</div>
          )}
          <div class="actions">
            <button class="on" disabled={frozen} onClick={save}>Сохранить настройки (версия {ev.configVersion + 1})</button>
            <button class="ghost" onClick={loadEvent}>Сбросить правки</button>
            {note && <span class="hint">{note}</span>}
          </div>

          <section class="panel">
            <h2>Расширенно: настройки целиком (JSON)</h2>
            <p class="hint">Для того, чего нет в форме: каналы, жюри, табло, лимиты. Неизвестные разделы сервер отклонит.</p>
            <textarea rows={8} spellcheck={false} disabled={frozen} value={json ?? JSON.stringify(draft, null, 2)} onInput={(x) => setJson(val(x))} />
            <div class="actions">
              <button disabled={frozen || json === null} onClick={() => {
                try { const o = JSON.parse(json!); setDraft(o); setScale((o.scoring?.scale ?? []).join(', ')); setLocales((o.locales ?? []).join(', ')); setJson(null); setErrors({}); }
                catch { setErrors({ '': 'Это не JSON: проверьте запятые и кавычки' }); }
              }}>Применить к форме</button>
            </div>
          </section>

          <section class="panel">
            <h2>История настроек</h2>
            <ul class="log">
              {versions.map((v) => (
                <li key={v.version}>
                  <b>v{v.version}</b> <time>{new Date(v.ts).toLocaleString()}</time> · {v.actor}
                  {v.version !== ev.configVersion && !frozen && <> <button class="ghost chip" onClick={() => { setDraft(structuredClone(v.config)); setScale((v.config.scoring?.scale ?? []).join(', ')); setLocales((v.config.locales ?? []).join(', ')); setNote(`Загружена версия ${v.version}: нажмите «Сохранить», чтобы вернуть её как новую`); }}>вернуть в форму</button></>}
                </li>
              ))}
            </ul>
          </section>
        </>
      )}

      {confirm && <ConfirmBox c={confirm} onClose={(r) => { setConfirm(null); if (r) { report(r); loadEvent(); loadList(); } }} />}
    </>
  );
}
