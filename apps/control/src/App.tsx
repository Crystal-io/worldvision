import { useCallback, useEffect, useState } from 'preact/hooks';
import type { ComponentChildren } from 'preact';
import * as api from './api';
import { Contestants } from './Contestants';
import { EventTab } from './EventTab';
import { ConfirmBox, type Confirm } from './Confirm';
import { qrCardsHtml, qrSvg } from '@worldvision/qr';
import { EXPORTS, SCENES, WINDOW_LABEL, allowed, auditLine, caps, compare, ROLE_LABEL, toggleId, type ExportKind } from './logic';
import type { ApiResult, AuditItem, BallotItem, ChainCheck, ControlState, Me, Overlay } from './types';

/** SVG для печати карточек: тот же постоянный QR (без ?c=), что и на экране. */
export function downloadQr(url: string): void {
  const blob = new Blob([qrSvg(url, { title: 'WorldVision' })], { type: 'image/svg+xml' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = 'worldvision-qr.svg';
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

/** Печатные карточки для столов (S-23): открывает лист A4 с карточками выбранного размера в новой вкладке. */
export function printQrCards(url: string, eventName: string, caption: string | null, sizeMm: number): void {
  const html = qrCardsHtml({ url, eventName, caption: caption ?? '', sizeMm });
  const w = window.open('', '_blank');
  if (!w) return;
  w.document.open();
  w.document.write(html);
  w.document.close();
  w.focus();
  w.print(); // всё на странице встроено (SVG, системный шрифт) — ждать загрузки нечего
}

/** Отдать браузеру готовый файл под именем, которое прислал сервер. */
function saveBlob(blob: Blob, filename: string): void {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

function Exports({ onResult }: { onResult: (r: ApiResult<unknown>) => void }) {
  const [busy, setBusy] = useState<ExportKind | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const run = async (kind: ExportKind) => {
    setBusy(kind);
    const r = await api.exportFile(kind);
    setBusy(null);
    onResult(r);
    if (r.ok) { saveBlob(r.data.blob, r.data.filename); setDone(r.data.filename); }
  };
  return (
    <Panel title="Выгрузки">
      <div class="actions wrap-btn">
        {EXPORTS.map((x) => (
          <button key={x.kind} disabled={busy !== null} title={x.hint} onClick={() => run(x.kind)}>
            {busy === x.kind ? 'Готовим…' : x.label}
          </button>
        ))}
      </div>
      <ul class="hint">
        {EXPORTS.map((x) => <li key={x.kind}><b>{x.label}</b> — {x.hint}</li>)}
      </ul>
      <p class="hint">Устройства в выгрузке — только анонимные отпечатки: ни идентификатора устройства, ни IP там нет. Отчёт берёт «на табло» из текущего кадра, поэтому снимайте его после финала.</p>
      {done && <p class="hint">Скачано: <code>{done}</code></p>}
    </Panel>
  );
}

function Panel({ title, children }: { title: string; children: ComponentChildren }) {
  return <section class="panel"><h2>{title}</h2>{children}</section>;
}

function Ballots({ canQuarantine, requireApprover, onResult }: { canQuarantine: boolean; requireApprover: boolean; onResult: (r: ApiResult<unknown>) => void }) {
  const [items, setItems] = useState<BallotItem[]>([]);
  const [only, setOnly] = useState(false);
  const [sel, setSel] = useState<Set<string>>(new Set());
  const [reason, setReason] = useState('');
  const [approver, setApprover] = useState('');
  const [note, setNote] = useState<string | null>(null);

  const load = useCallback(async () => {
    const r = await api.getBallots(only);
    if (r.ok) setItems(r.data.items);
  }, [only]);
  useEffect(() => { load(); const id = setInterval(load, 3000); return () => clearInterval(id); }, [load]);

  const apply = async (q: boolean) => {
    const r = await api.quarantine([...sel], q, reason.trim(), approver.trim() || undefined);
    onResult(r);
    if (r.ok) { setNote(`Изменено: ${r.data.changed} из ${r.data.requested}`); setSel(new Set()); setReason(''); load(); }
  };
  const can = sel.size > 0 && reason.trim().length >= 3 && (!requireApprover || approver.trim().length >= 2);

  return (
    <Panel title="Бюллетени и карантин">
      <label class="chk"><input type="checkbox" checked={only} onChange={() => setOnly(!only)} /> только в карантине</label>
      <div class="scroll">
        <table>
          <thead><tr>{canQuarantine && <th />}<th>seq</th><th>время</th><th>устройство</th><th>выбор (по местам)</th><th>статус</th></tr></thead>
          <tbody>
            {items.map((b) => (
              <tr key={b.id} class={b.quarantined ? 'q' : ''}>
                {canQuarantine && <td><input type="checkbox" checked={sel.has(b.id)} onChange={() => setSel(toggleId(sel, b.id))} /></td>}
                <td>{b.seq}</td>
                <td>{new Date(b.createdAt).toLocaleTimeString()}</td>
                <td><code>{b.device}</code></td>
                <td>{b.picks.map((p) => p.code).join(' ')}</td>
                <td>{b.quarantined ? `карантин: ${b.reason ?? ''}` : 'учтён'}</td>
              </tr>
            ))}
            {items.length === 0 && <tr><td colSpan={canQuarantine ? 6 : 5} class="hint">Бюллетеней нет</td></tr>}
          </tbody>
        </table>
      </div>
      {canQuarantine && <div class="actions wrap-btn">
        <input class="grow" placeholder="Причина (обязательно)" value={reason} onInput={(e) => setReason((e.target as HTMLInputElement).value)} />
        {requireApprover && <input placeholder="Второй подтверждающий" value={approver} onInput={(e) => setApprover((e.target as HTMLInputElement).value)} />}
        <button class="danger" disabled={!can} onClick={() => apply(true)}>В карантин ({sel.size})</button>
        <button disabled={!can} onClick={() => apply(false)}>Снять ({sel.size})</button>
      </div>}
      {note && <p class="hint">{note}</p>}
    </Panel>
  );
}

function Audit() {
  const [items, setItems] = useState<AuditItem[]>([]);
  const [chain, setChain] = useState<ChainCheck | null>(null);
  const [busy, setBusy] = useState(false);
  const load = useCallback(async () => { const r = await api.getAudit(); if (r.ok) setItems(r.data.items); }, []);
  useEffect(() => { load(); const id = setInterval(load, 4000); return () => clearInterval(id); }, [load]);
  return (
    <Panel title="Журнал действий">
      <div class="actions">
        <button disabled={busy} onClick={async () => { setBusy(true); const r = await api.chainCheck(); setBusy(false); if (r.ok) setChain(r.data); load(); }}>Проверить цепочку голосов</button>
        {chain && <span class={chain.ok ? 'okc' : 'badc'}>{chain.ok ? `Цела: ${chain.count} записей` : `НАРУШЕНА на seq ${chain.brokenAtSeq}`}</span>}
      </div>
      <ul class="log">
        {items.map((a) => <li key={a.id}><time>{new Date(a.ts).toLocaleTimeString()}</time> {auditLine(a)}</li>)}
        {items.length === 0 && <li class="hint">Записей пока нет</li>}
      </ul>
    </Panel>
  );
}

function Login({ onDone, note }: { onDone: (m: Me) => void; note: string | null }) {
  const [u, setU] = useState('');
  const [pw, setPw] = useState('');
  const [code, setCode] = useState('');
  const [err, setErr] = useState<string | null>(note);
  const [busy, setBusy] = useState(false);
  const field = (set: (v: string) => void) => (e: Event) => set((e.target as HTMLInputElement).value);
  return (
    <main class="login">
      <h1>Пульт режиссёра</h1>
      <form class="col" onSubmit={async (e) => {
        e.preventDefault();
        setBusy(true);
        const r = await api.login(u.trim(), pw, code.trim());
        setBusy(false);
        if (r.ok) onDone(r.data); else { setErr(r.message); setCode(''); }
      }}>
        <input placeholder="Логин" autocomplete="username" value={u} onInput={field(setU)} autofocus />
        <input type="password" placeholder="Пароль" autocomplete="current-password" value={pw} onInput={field(setPw)} />
        <input placeholder="Код из приложения (6 цифр)" inputMode="numeric" autocomplete="one-time-code" maxLength={6} value={code} onInput={field((v) => setCode(v.replace(/\D/g, '')))} />
        <button disabled={busy || !u || !pw || code.length !== 6}>Войти</button>
      </form>
      {err && <p class="err">{err}</p>}
    </main>
  );
}

export function App() {
  const [me, setMe] = useState<Me | null | undefined>(undefined); // undefined — ещё проверяем сессию
  const [note, setNote] = useState<string | null>(null);
  const [s, setS] = useState<ControlState | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [link, setLink] = useState(true);
  const [confirm, setConfirm] = useState<Confirm | null>(null);
  const [target, setTarget] = useState('');
  const [tab, setTab] = useState<'show' | 'people' | 'event'>('show');
  const [cardSize, setCardSize] = useState(70);
  const [eventId, setEventId] = useState<string | null>(null);

  useEffect(() => { api.me().then((r) => setMe(r.ok ? r.data : null)); }, []);

  const expired = () => { setMe(null); setS(null); setNote('Сессия закончилась, войдите снова'); };

  const refresh = useCallback(async () => {
    if (!me) return;
    const r = await api.getState();
    if (r.ok) { setS(r.data); setLink(true); return; }
    if (r.status === 401) { expired(); return; }
    if (r.status === 0) setLink(false);
    else if (r.status === 404) { setS(null); setLink(true); } // нет активного события — не ошибка
  }, [me]);

  useEffect(() => {
    refresh();
    const id = setInterval(refresh, 1000);
    return () => clearInterval(id);
  }, [refresh]);

  const act = async (p: Promise<ApiResult<unknown>>) => {
    const r = await p;
    if (!r.ok && r.status === 401) { expired(); return; }
    setErr(r.ok ? null : r.message);
    refresh();
  };
  const ask = (c: Confirm) => setConfirm(c);

  if (me === undefined) return <main class="login"><p>Загрузка…</p></main>;
  if (me === null) return <Login note={note} onDone={(m) => { setNote(null); setMe(m); }} />;
  const c = caps(me.roles);
  const reportRes = (r: ApiResult<unknown>) => { if (!r.ok && r.status === 401) expired(); else setErr(r.ok ? null : r.message); };

  // Активного события (репетиция или бой) может не быть: администратору всё равно нужны вкладки, чтобы его создать и запустить
  if (!s) {
    return (
      <main class="wrap">
        <header>
          <h1>WorldVision</h1>
          <span class="grow" />
          <span class="who">{me.username} · {me.roles.map((x) => ROLE_LABEL[x]).join(', ')}</span>
          <button class="ghost" onClick={async () => { await api.logout(); setMe(null); setS(null); setNote(null); }}>Выйти</button>
        </header>
        {c.events ? (
          <>
            <nav class="tabs">
              <button class={tab === 'people' ? 'on' : ''} onClick={() => setTab('people')}>Участники</button>
              <button class={tab !== 'people' ? 'on' : ''} onClick={() => setTab('event')}>Событие</button>
            </nav>
            {err && <div class="err" onClick={() => setErr(null)}>{err}</div>}
            <p class="hint">Сейчас нет события в репетиции или в бою: пульт показа появится после запуска репетиции (вкладка «Событие»).</p>
            {tab === 'people' ? <Contestants event={eventId} report={reportRes} /> : <EventTab eventId={eventId} setEventId={setEventId} report={reportRes} />}
          </>
        ) : <p class="err">{err ?? 'Сейчас нет активного события. Попросите администратора запустить репетицию.'}</p>}
      </main>
    );
  }
  const a = allowed(s);
  const rows = compare(s);
  const live = s.eventStatus === 'live';

  return (
    <main class="wrap">
      <header>
        <h1>{s.name}</h1>
        <span class={`badge ${live ? 'live' : 'reh'}`}>{live ? 'БОЙ' : 'РЕПЕТИЦИЯ'}</span>
        <span class="grow" />
        {!link && <span class="badge lost">нет связи</span>}
        <span class="who">{me.username} · {me.roles.map((x) => ROLE_LABEL[x]).join(', ')}</span>
        <button class="ghost" onClick={async () => { await api.logout(); setMe(null); setS(null); setNote(null); }}>Выйти</button>
      </header>
      {c.contestants && (
        <nav class="tabs">
          <button class={tab === 'show' ? 'on' : ''} onClick={() => setTab('show')}>Шоу</button>
          <button class={tab === 'people' ? 'on' : ''} onClick={() => setTab('people')}>Участники</button>
          <button class={tab === 'event' ? 'on' : ''} onClick={() => setTab('event')}>Событие</button>
        </nav>
      )}
      {err && <div class="err" onClick={() => setErr(null)}>{err}</div>}

      {tab === 'event' && c.events && <EventTab eventId={eventId} setEventId={setEventId} report={(r) => { if (!r.ok && r.status === 401) expired(); else setErr(r.ok ? null : r.message); }} />}

      {tab === 'people' && c.contestants && <Contestants event={eventId} report={(r) => { if (!r.ok && r.status === 401) expired(); else setErr(r.ok ? null : r.message); }} />}

      {(tab === 'show' || !c.contestants) && <>
      <div class="metrics">
        <div><b>{s.ballots}</b><span>бюллетеней</span></div>
        <div><b>{s.quarantined}</b><span>в карантине</span></div>
        <div><b>{s.boardsConnected}</b><span>экранов</span></div>
        <div><b class={`w-${s.window.status}`}>{WINDOW_LABEL[s.window.status]}</b><span>окно голосования</span></div>
        <div><b>{s.mode === 'equalize' ? 'Все вместе' : 'Real'}</b><span>режим</span></div>
      </div>

      {c.show && <div class="grid">
        <Panel title="Окно голосования">
          <div class="actions">
            <button disabled={!a.open} onClick={() => ask({ title: 'Открыть голосование?', text: 'Зрители смогут голосовать.', steps: 1, run: () => api.windowAction('open') })}>Открыть</button>
            <button class="danger" disabled={!a.close} onClick={() => ask({ title: 'Закрыть голосование?', text: `Приём голосов остановится (после ${s.window.graceSec} с допуска). Открыть снова будет нельзя.`, steps: 2, run: () => api.windowAction('close') })}>Закрыть</button>
          </div>
        </Panel>

        <Panel title="Сцена на табло">
          <div class="actions wrap-btn">
            {SCENES.map((x) => (
              <button key={x.id} class={s.scene === x.id ? 'on' : ''} onClick={() => act(api.setScene(x.id))}>{x.label}</button>
            ))}
          </div>
        </Panel>

        <Panel title="QR на экране">
          <p class="hint">Ссылка: <code>{s.voteUrl}</code>{s.qr.code ? <> · предвыбор <b>{s.qr.code}</b></> : ' · общий QR, как на карточках'}</p>
          <div class="actions wrap-btn">
            <span class="hint">Таймер:</span>
            {[1, 2, 3, 5].map((m) => <button key={m} disabled={s.window.status !== 'open'} onClick={() => act(api.setTimer(m * 60))}>{m} мин</button>)}
            <button class="ghost" disabled={!s.qr.closeAt} onClick={() => act(api.setTimer(null))}>Снять</button>
            {s.qr.closeAt && <span class="hint">до {new Date(s.qr.closeAt).toLocaleTimeString()}</span>}
          </div>
          <div class="actions wrap-btn">
            <select value={s.qr.code ?? ''} onChange={(e) => act(api.setQr((e.target as HTMLSelectElement).value || null))}>
              <option value="">Без предвыбора</option>
              {s.raw.map((x) => <option key={x.code} value={x.code}>Предвыбор: {x.code}</option>)}
            </select>
            <button onClick={() => downloadQr(s.voteUrl)}>Скачать QR (SVG)</button>
          </div>
          <div class="actions wrap-btn">
            <span class="hint">Карточки на стол:</span>
            <select value={cardSize} onChange={(e) => setCardSize(Number((e.target as HTMLSelectElement).value))}>
              <option value={50}>50×50 мм</option>
              <option value={70}>70×70 мм</option>
              <option value={100}>100×100 мм</option>
            </select>
            <button onClick={() => printQrCards(s.voteUrl, s.name, s.qrCaption, cardSize)}>Печать карточек (PDF)</button>
          </div>
          <p class="hint">Таймер только на экране: окно закрывает режиссёр кнопкой.</p>
        </Panel>

        <Panel title="Экстренное">
          <div class="actions wrap-btn">
            {([['freeze', 'Заморозить числа'], ['blackout', 'Чёрный экран'], ['emergency', 'Технический перерыв']] as [Overlay, string][]).map(([o, label]) => (
              <button key={o} class={s.overlay === o ? 'on warn' : ''} onClick={() => act(api.setOverlay(o, s.overlay !== o))}>{label}</button>
            ))}
          </div>
          {s.overlay && <p class="hint">Включено: {s.overlay}. Нажмите ещё раз, чтобы снять.</p>}
        </Panel>

        <Panel title="Финал «Все вместе»">
          {s.finale ? (
            <p>Идёт финал: {Math.round((s.finale.t ?? 0) * 100)}% из {s.finale.durationSec} с</p>
          ) : (
            <>
              <div class="actions">
                <input class="num" inputMode="numeric" placeholder="target (авто)" value={target} onInput={(e) => setTarget((e.target as HTMLInputElement).value.replace(/\D/g, ''))} />
                <button class="danger" disabled={!a.finaleStart} onClick={() => ask({ title: 'Запустить финал?', text: 'Табло начнёт сводить счёт к одному значению.', steps: 2, run: () => api.startFinale(target ? Number(target) : undefined) })}>Запустить финал</button>
              </div>
              {a.finaleWhy && <p class="hint">{a.finaleWhy}</p>}
            </>
          )}
          {a.finaleReset && <button class="ghost" onClick={() => ask({ title: 'Сбросить финал?', text: 'Только для репетиции.', steps: 1, run: () => api.resetFinale() })}>Сбросить (репетиция)</button>}
        </Panel>
      </div>}

      <Panel title="Raw ↔ на табло">
        <table>
          <thead><tr><th>Код</th><th class="r">Raw</th><th class="r">На табло</th><th class="r">Δ</th><th class="r">Место</th></tr></thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.code}><td>{r.code}</td><td class="r">{r.raw}</td><td class="r">{r.shown}</td><td class={`r ${r.diff ? 'delta' : ''}`}>{r.diff ? (r.diff > 0 ? `+${r.diff}` : r.diff) : '—'}</td><td class="r">{r.rank}</td></tr>
            ))}
          </tbody>
        </table>
      </Panel>

      {c.ballots && <Ballots canQuarantine={c.quarantine} requireApprover={s.quarantineRequiresApprover} onResult={(r) => { setErr(r.ok ? null : r.message); refresh(); }} />}
      {c.audit && <Audit />}
      {c.exports && <Exports onResult={reportRes} />}
      </>}

      {confirm && <ConfirmBox c={confirm} onClose={(r) => { setConfirm(null); if (r) { setErr(r.ok ? null : r.message); refresh(); } }} />}
    </main>
  );
}
