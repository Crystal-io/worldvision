import { useCallback, useEffect, useState } from 'preact/hooks';
import * as api from './api';
import { CONSENT_METHODS, PURPOSES, PURPOSE_LABEL, parseList } from './logic';
import type { AdminContestant, ApiResult, ConsentLogItem, Purpose } from './types';

type Report = (r: ApiResult<unknown>) => void;
const field = (set: (v: string) => void) => (e: Event) => set((e.target as HTMLInputElement).value);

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
  const [name, setName] = useState(c.name);
  const [photo, setPhoto] = useState(c.photoKey ?? '');
  const [flag, setFlag] = useState(c.flag ?? '');
  const [order, setOrder] = useState(String(c.order));
  const patch = async (p: Parameters<typeof api.adminPatch>[1]) => { const r = await api.adminPatch(c.id, p, event); report(r); if (r.ok) { setEdit(false); reload(); } };
  return (
    <tr class={c.active ? '' : 'q'}>
      <td>{edit && !locked ? <input class="num s" value={order} onInput={field((v) => setOrder(v.replace(/\D/g, '')))} /> : c.order}</td>
      <td><code>{c.code}</code></td>
      <td>{c.flag} {c.country}</td>
      <td>{edit ? <input value={name} onInput={field(setName)} /> : c.name}</td>
      <td>{edit ? <span class="actions"><input class="num" placeholder="photos/ua.jpg" value={photo} onInput={field(setPhoto)} /><input class="num s" placeholder="🏳️" value={flag} onInput={field(setFlag)} /></span> : (c.photoKey ?? '—')}</td>
      <td>
        <span class="actions wrap-btn">
          {PURPOSES.map((p) => <button key={p} class={`chip ${c.consents[p] ? 'on' : ''}`} title={PURPOSE_LABEL[p]} onClick={() => askConsent(p)}>{PURPOSE_LABEL[p]}</button>)}
        </span>
      </td>
      <td>
        <span class="actions">
          {edit
            ? <><button class="on" onClick={() => patch({ name: name.trim(), photoKey: photo.trim() || null, flag: flag.trim() || null, ...(locked ? {} : { order: Number(order) }) })}>Сохранить</button><button class="ghost" onClick={() => setEdit(false)}>Отмена</button></>
            : <button onClick={() => setEdit(true)}>Изменить</button>}
          <button class="ghost" disabled={locked} title={locked ? 'Окно голосования уже открывалось' : ''} onClick={() => patch({ active: !c.active })}>{c.active ? 'Скрыть' : 'Вернуть'}</button>
        </span>
      </td>
    </tr>
  );
}

export function Contestants({ report, event }: { report: Report; event: string | null }) {
  const [items, setItems] = useState<AdminContestant[]>([]);
  const [win, setWin] = useState<'not_open' | 'open' | 'closed'>('not_open');
  const [dlg, setDlg] = useState<{ c: AdminContestant; p: Purpose } | null>(null);
  const [f, setF] = useState({ code: '', country: '', name: '', order: '', photoKey: '', flag: '' });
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

  const add = async () => {
    const r = await api.adminCreate([{ code: f.code.trim(), country: f.country.trim().toUpperCase(), name: f.name.trim(), order: f.order ? Number(f.order) : nextOrder,
      ...(f.photoKey.trim() ? { photoKey: f.photoKey.trim() } : {}), ...(f.flag.trim() ? { flag: f.flag.trim() } : {}) }], event);
    report(r);
    if (r.ok) { setF({ code: '', country: '', name: '', order: '', photoKey: '', flag: '' }); load(); }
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
      {!frozen && locked && <div class="err">Голосование {win === 'open' ? 'открыто' : 'закрыто'}: состав и порядок участников заблокированы. Имя, фото и согласия менять можно.</div>}

      <section class="panel">
        <h2>Участники ({items.length})</h2>
        <div class="scroll tall"><table>
          <thead><tr><th>№</th><th>Код</th><th>Страна</th><th>Имя</th><th>Фото</th><th>Согласия (нажмите, чтобы изменить)</th><th /></tr></thead>
          <tbody>
            {items.map((c) => <Row key={c.id + c.name + c.order + (c.photoKey ?? '') + (c.flag ?? '') + c.active} c={c} locked={locked} report={report} reload={load} askConsent={(p) => setDlg({ c, p })} event={event} />)}
            {items.length === 0 && <tr><td colSpan={7} class="hint">Участников пока нет</td></tr>}
          </tbody>
        </table></div>
      </section>

      {!locked && (
        <div class="grid">
          <section class="panel">
            <h2>Добавить участника</h2>
            <div class="actions wrap-btn">
              <input class="num s" placeholder="Код" value={f.code} onInput={field((v) => setF({ ...f, code: v }))} />
              <input class="num s" placeholder="Страна" maxLength={2} value={f.country} onInput={field((v) => setF({ ...f, country: v.toUpperCase() }))} />
              <input class="grow" placeholder="Имя" value={f.name} onInput={field((v) => setF({ ...f, name: v }))} />
              <input class="num s" placeholder={`№ ${nextOrder}`} value={f.order} onInput={field((v) => setF({ ...f, order: v.replace(/\D/g, '') }))} />
              <input class="num" placeholder="Фото: photos/ua.jpg" value={f.photoKey} onInput={field((v) => setF({ ...f, photoKey: v }))} />
              <input class="num s" placeholder="Флаг" value={f.flag} onInput={field((v) => setF({ ...f, flag: v }))} />
              <button class="on" disabled={!f.code || f.country.length !== 2 || !f.name} onClick={add}>Добавить</button>
            </div>
            <p class="hint">Новый участник без согласий: на табло только код страны, пока родитель не разрешит имя и фото.</p>
          </section>
          <section class="panel">
            <h2>Импорт списком</h2>
            <textarea rows={5} placeholder={'код;страна;имя[;порядок]\nUA;UA;Соня\nAM;AM;Ани'} value={bulk} onInput={field(setBulk)} />
            {bulkErr.map((e) => <div class="err" key={e}>{e}</div>)}
            <div class="actions"><button class="on" disabled={!bulk.trim()} onClick={importList}>Импортировать</button></div>
          </section>
        </div>
      )}

      {dlg && <ConsentDialog event={event} c={dlg.c} purpose={dlg.p} report={report} onClose={() => { setDlg(null); load(); }} />}
    </>
  );
}
