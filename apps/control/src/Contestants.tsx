import { useCallback, useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { countries, flagEmoji } from '@worldvision/countries';
import * as api from './api';
import { CONSENT_METHODS, PURPOSES, PURPOSE_LABEL, age, ageLabel, birthDateError, parseList, photoPreviewUrl } from './logic';
import type { AdminContestant, ApiResult, ConsentLogItem, Purpose } from './types';

type Report = (r: ApiResult<unknown>) => void;
const field = (set: (v: string) => void) => (e: Event) => set((e.target as HTMLInputElement).value);
const today = () => new Date().toISOString().slice(0, 10);

/** Страна — только из списка ISO 3166-1: флаг и название берутся из кода, руками их не вводят. */
function CountrySelect({ value, onChange, disabled }: { value: string; onChange: (v: string) => void; disabled?: boolean }) {
  const list = useMemo(() => countries('ru'), []);
  return (
    <select value={value} disabled={disabled} onChange={(e) => onChange((e.target as HTMLSelectElement).value)}>
      <option value="">— страна —</option>
      {list.map((c) => <option key={c.code} value={c.code}>{c.flag} {c.name} ({c.code})</option>)}
    </select>
  );
}

/** Поле фотографии: выбор файла, загрузка на сервер, предпросмотр и снятие. */
function PhotoField({ value, onChange, report }: { value: string | null; onChange: (key: string | null) => void; report: Report }) {
  const [busy, setBusy] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const url = photoPreviewUrl(value);
  const pick = async (e: Event) => {
    const file = (e.target as HTMLInputElement).files?.[0];
    if (!file) return;
    setBusy(true);
    const r = await api.uploadPhoto(file);
    setBusy(false);
    if (input.current) input.current.value = ''; // чтобы тот же файл можно было выбрать снова
    if (!r.ok) { report(r); return; }
    onChange(r.data.photoKey);
  };
  return (
    <span class="photo-field">
      {url
        ? <img class="thumb" src={url} alt="" />
        : <span class="thumb empty" title={value ?? 'фотографии нет'}>{value ? '🗂' : '—'}</span>}
      <span class="actions">
        <input ref={input} type="file" accept="image/jpeg,image/png,image/webp" disabled={busy} onChange={pick} />
        {value && <button class="ghost" type="button" disabled={busy} onClick={() => onChange(null)}>Убрать</button>}
      </span>
      {busy && <em>загружаю…</em>}
    </span>
  );
}

function ConsentDialog({ c, purpose, onClose, report, event }: { c: AdminContestant; purpose: Purpose; onClose: () => void; report: Report; event: string | null }) {
  const granted = c.consents[purpose];
  const [method, setMethod] = useState(CONSENT_METHODS[0]!);
  const [version, setVersion] = useState('v1');
  const [proof, setProof] = useState('');
  const [log, setLog] = useState<ConsentLogItem[]>([]);
  useEffect(() => { api.adminConsents(c.id, event).then((r) => { if (r.ok) setLog(r.data.items.filter((x) => x.purpose === purpose)); }); }, [c.id, purpose, event]);
  const save = async () => {
    const r = await api.adminConsent(c.id, { purpose, granted: !granted, textVersion: version.trim(), method, ...(proof.trim() ? { proofRef: proof.trim() } : {}) }, event);
    report(r);
    if (r.ok) onClose();
  };
  return (
    <div class="modal"><div class="dialog wide" role="dialog" aria-modal="true">
      <h2>{c.name}: {PURPOSE_LABEL[purpose]}</h2>
      <p>Сейчас: <b>{granted ? 'согласие действует' : 'нет согласия'}</b>. {granted ? 'Отзыв вступит в силу сразу.' : 'Согласие даёт родитель или опекун.'}</p>
      <label>Способ подтверждения<select value={method} onChange={field(setMethod)}>{CONSENT_METHODS.map((m) => <option key={m}>{m}</option>)}</select></label>
      <label>Версия показанного текста<input value={version} onInput={field(setVersion)} /></label>
      <label>Ссылка на документ (необязательно)<input value={proof} onInput={field(setProof)} placeholder="например, docs/consent-42.pdf" /></label>
      {log.length > 0 && <ul class="log">{log.map((x) => <li key={x.id}><time>{new Date(x.ts).toLocaleString()}</time> {x.granted ? 'дано' : 'отозвано'} · {x.method} · {x.actor}</li>)}</ul>}
      <div class="actions"><button onClick={onClose}>Отмена</button><button class={granted ? 'danger' : 'on'} onClick={save}>{granted ? 'Отозвать согласие' : 'Записать согласие'}</button></div>
    </div></div>
  );
}

function Row({ c, locked, report, reload, askConsent, event }: { c: AdminContestant; locked: boolean; report: Report; reload: () => void; askConsent: (p: Purpose) => void; event: string | null }) {
  const [edit, setEdit] = useState(false);
  const [eraseConfirm, setEraseConfirm] = useState(false);
  const erase = async () => {
    const r = await api.adminErase(c.id, event);
    report(r);
    setEraseConfirm(false);
    if (r.ok) reload();
  };
  const [name, setName] = useState(c.name);
  const [country, setCountry] = useState(c.country);
  const [birth, setBirth] = useState(c.birthDate ?? '');
  const [photo, setPhoto] = useState<string | null>(c.photoKey);
  const [order, setOrder] = useState(String(c.order));
  const birthErr = birthDateError(birth);
  const patch = async (p: Parameters<typeof api.adminPatch>[1]) => { const r = await api.adminPatch(c.id, p, event); report(r); if (r.ok) { setEdit(false); reload(); } };
  const save = () => patch({
    name: name.trim(), photoKey: photo, birthDate: birth || null,
    ...(locked ? {} : { country, order: Number(order) }), // страна и порядок — состав списка: только пока окно не открывалось
  });
  return (
    <tr class={c.active ? '' : 'q'}>
      <td>{edit && !locked ? <input class="num s" value={order} onInput={field((v) => setOrder(v.replace(/\D/g, '')))} /> : c.order}</td>
      <td><code>{c.code}</code></td>
      <td>{edit && !locked
        ? <CountrySelect value={country} onChange={setCountry} />
        : <>{c.flag ?? flagEmoji(c.country)} {c.country}</>}</td>
      <td>{edit ? <input value={name} onInput={field(setName)} /> : c.name}</td>
      <td class={edit && birthErr ? 'fld bad' : ''}>
        {edit
          ? <><input type="date" max={today()} value={birth} onInput={field(setBirth)} />{birthErr && <em class="e">{birthErr}</em>}</>
          : <span title={c.birthDate ?? ''}>{ageLabel(age(c.birthDate))}</span>}
      </td>
      <td>{edit ? <PhotoField value={photo} onChange={setPhoto} report={report} /> : (photoPreviewUrl(c.photoKey) ? <img class="thumb" src={photoPreviewUrl(c.photoKey)!} alt="" /> : (c.photoKey ?? '—'))}</td>
      <td>
        <span class="actions wrap-btn">
          {PURPOSES.map((p) => <button key={p} class={`chip ${c.consents[p] ? 'on' : ''}`} title={PURPOSE_LABEL[p]} onClick={() => askConsent(p)}>{PURPOSE_LABEL[p]}</button>)}
        </span>
      </td>
      <td>
        {eraseConfirm ? (
          <span class="actions wrap-btn">
            <span class="hint">Стереть имя, дату рождения и фото без возврата?</span>
            <button class="danger" onClick={erase}>Да, удалить</button>
            <button class="ghost" onClick={() => setEraseConfirm(false)}>Отмена</button>
          </span>
        ) : (
          <span class="actions">
            {edit
              ? <><button class="on" disabled={!name.trim() || !!birthErr} onClick={save}>Сохранить</button><button class="ghost" onClick={() => setEdit(false)}>Отмена</button></>
              : <button onClick={() => setEdit(true)}>Изменить</button>}
            <button class="ghost" disabled={locked} title={locked ? 'Окно голосования уже открывалось' : ''} onClick={() => patch({ active: !c.active })}>{c.active ? 'Скрыть' : 'Вернуть'}</button>
            <button class="ghost" title="Удалить личные данные по запросу (CN-09): имя, дату рождения и фото" onClick={() => setEraseConfirm(true)}>Удалить личные данные</button>
          </span>
        )}
      </td>
    </tr>
  );
}

const EMPTY = { code: '', country: '', name: '', birthDate: '', order: '', photoKey: null as string | null };

export function Contestants({ report, event }: { report: Report; event: string | null }) {
  const [items, setItems] = useState<AdminContestant[]>([]);
  const [win, setWin] = useState<'not_open' | 'open' | 'closed'>('not_open');
  const [dlg, setDlg] = useState<{ c: AdminContestant; p: Purpose } | null>(null);
  const [f, setF] = useState({ ...EMPTY });
  const [bulk, setBulk] = useState('');
  const [bulkErr, setBulkErr] = useState<string[]>([]);
  const [frozen, setFrozen] = useState(false);

  const load = useCallback(async () => {
    const r = await api.adminList(event);
    if (r.ok) { setItems(r.data.items); setWin(r.data.windowStatus); setFrozen(r.data.event.status === 'finished' || r.data.event.status === 'archived'); } else report(r);
  }, [event]);
  useEffect(() => { load(); }, [load]);

  const locked = win !== 'not_open' || frozen;
  const nextOrder = items.reduce((m, x) => Math.max(m, x.order), 0) + 1;
  const birthErr = birthDateError(f.birthDate);
  const codeTaken = items.some((x) => x.code.toUpperCase() === f.code.trim().toUpperCase());
  const canAdd = !!f.code.trim() && !!f.country && !!f.name.trim() && !birthErr && !codeTaken;

  const add = async () => {
    const r = await api.adminCreate([{
      code: f.code.trim(), country: f.country, name: f.name.trim(), order: f.order ? Number(f.order) : nextOrder,
      flag: flagEmoji(f.country), ...(f.birthDate ? { birthDate: f.birthDate } : {}), ...(f.photoKey ? { photoKey: f.photoKey } : {}),
    }], event);
    report(r);
    if (r.ok) { setF({ ...EMPTY }); load(); }
  };
  const importList = async () => {
    const p = parseList(bulk, items.reduce((m, x) => Math.max(m, x.order), 0));
    setBulkErr(p.errors);
    if (p.errors.length || p.items.length === 0) return;
    const r = await api.adminCreate(p.items, event);
    report(r);
    if (r.ok) { setBulk(''); load(); }
  };

  return (
    <>
      {frozen && <div class="err">Событие завершено: участников менять нельзя. Согласия (в том числе отзыв) — можно.</div>}
      {!frozen && locked && <div class="err">Голосование {win === 'open' ? 'открыто' : 'закрыто'}: состав, страны и порядок участников заблокированы. Имя, дата рождения, фото и согласия менять можно.</div>}

      <section class="panel">
        <h2>Участники ({items.length})</h2>
        <div class="scroll tall"><table>
          <thead><tr>
            <th title="Порядок выступления на сцене">№ выхода</th>
            <th title="Короткий идентификатор: ссылка ?c=КОД и колонка на табло">Код</th>
            <th>Страна</th><th>Имя</th><th>Возраст</th><th>Фото</th>
            <th>Согласия (нажмите, чтобы изменить)</th><th />
          </tr></thead>
          <tbody>
            {items.map((c) => <Row key={c.id + c.name + c.order + c.country + (c.birthDate ?? '') + (c.photoKey ?? '') + c.active} c={c} locked={locked} report={report} reload={load} askConsent={(p) => setDlg({ c, p })} event={event} />)}
            {items.length === 0 && <tr><td colSpan={8} class="hint">Участников пока нет</td></tr>}
          </tbody>
        </table></div>
      </section>

      {!locked && (
        <div class="grid">
          <section class="panel">
            <h2>Добавить участника</h2>
            <div class="form-grid">
              <label class={`fld ${codeTaken ? 'bad' : ''}`}>
                <span>Код</span>
                <input value={f.code} maxLength={16} placeholder="UA" onInput={field((v) => setF({ ...f, code: v }))} />
                <em class={codeTaken ? 'e' : ''}>{codeTaken ? 'такой код уже занят' : 'в ссылке ?c=КОД и на табло'}</em>
              </label>
              <label class="fld">
                <span>№ выхода</span>
                <input class="num s" placeholder={String(nextOrder)} value={f.order} onInput={field((v) => setF({ ...f, order: v.replace(/\D/g, '') }))} />
                <em>порядок выступления; пусто — {nextOrder}</em>
              </label>
              <label class="fld">
                <span>Страна</span>
                <CountrySelect value={f.country} onChange={(v) => setF({ ...f, country: v })} />
                <em>флаг — {f.country ? `${flagEmoji(f.country)} из кода ${f.country}` : 'из выбранной страны'}</em>
              </label>
              <label class="fld">
                <span>Имя</span>
                <input value={f.name} onInput={field((v) => setF({ ...f, name: v }))} />
                <em>на табло — только при согласии «имя и страна»</em>
              </label>
              <label class={`fld ${birthErr ? 'bad' : ''}`}>
                <span>Дата рождения</span>
                <input type="date" max={today()} value={f.birthDate} onInput={field((v) => setF({ ...f, birthDate: v }))} />
                <em class={birthErr ? 'e' : ''}>{birthErr ?? (f.birthDate ? `возраст: ${ageLabel(age(f.birthDate))}` : 'необязательно; нужна для возраста')}</em>
              </label>
              <label class="fld">
                <span>Фотография</span>
                <PhotoField value={f.photoKey} onChange={(photoKey) => setF({ ...f, photoKey })} report={report} />
                <em>JPEG, PNG или WebP до 5 МБ</em>
              </label>
            </div>
            <div class="actions"><button class="on" disabled={!canAdd} onClick={add}>Добавить</button></div>
            <p class="hint">Новый участник без согласий: на табло только код страны, пока родитель не разрешит имя и фото. Дата рождения наружу не отдаётся никогда.</p>
          </section>
          <section class="panel">
            <h2>Импорт списком</h2>
            <textarea rows={5} placeholder={'код;страна;имя[;дата рождения][;№ выхода]\nUA;UA;Соня;2012-04-25\nAM;AM;Ани;2011-09-03;2'} value={bulk} onInput={field(setBulk)} />
            {bulkErr.map((e) => <div class="err" key={e}>{e}</div>)}
            <div class="actions"><button class="on" disabled={!bulk.trim()} onClick={importList}>Импортировать</button></div>
            <p class="hint">Страна — код ISO 3166-1 (UA, AM, KZ): флаг подставится сам. Фотографии загружаются по одной, уже после импорта.</p>
          </section>
        </div>
      )}

      {dlg && <ConsentDialog event={event} c={dlg.c} purpose={dlg.p} report={report} onClose={() => { setDlg(null); load(); }} />}
    </>
  );
}
