import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { qrPath } from '@worldvision/qr';
import { applyMessage, clock, initialState, remainingMs, rowLabel, setLink, viewOf, winners } from './logic';
import { connect } from './stream';
import type { BoardMessage, BoardState, Row } from './types';

const params = new URLSearchParams(location.search);
const TITLE = params.get('title') ?? 'WorldVision';
const DEBUG = params.has('debug');

/** Число плавно «докручивается» до нового значения. */
function Score({ value }: { value: number }) {
  const [shown, setShown] = useState(value);
  const from = useRef(value);
  useEffect(() => {
    const start = from.current;
    if (start === value) return;
    const t0 = performance.now();
    let raf = 0;
    const step = (t: number) => {
      const k = Math.min(1, (t - t0) / 600);
      const v = Math.round(start + (value - start) * (1 - (1 - k) ** 3));
      from.current = v;
      setShown(v);
      if (k < 1) raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [value]);
  return <span class="score">{shown}</span>;
}

function Line({ r, index }: { r: Row; index: number }) {
  return (
    <li class={`row${r.rank <= 3 ? ` top top${r.rank}` : ''}`} style={{ '--i': index }}>
      <span class="rank">{r.rank}</span>
      {r.flag && <span class="flag">{r.flag}</span>}
      {r.photoUrl ? <img class="photo" src={r.photoUrl} alt="" /> : <span class="photo ph" />}
      <span class="name">{rowLabel(r)}</span>
      <Score value={r.score} />
    </li>
  );
}

function Board({ m }: { m: BoardMessage }) {
  return (
    <main class="board" style={{ '--n': m.rows.length }}>
      <header>
        <h1>{TITLE}</h1>
        {m.banner && <div class="banner">{m.banner}</div>}
      </header>
      <ol class="rows">{m.rows.map((r, i) => <Line key={r.code} r={r} index={i} />)}</ol>
    </main>
  );
}

function Winner({ m }: { m: BoardMessage }) {
  const w = winners(m.rows);
  return (
    <main class="center winner">
      <div class="kicker">Победитель</div>
      {w.map((r) => (
        <div key={r.code} class="champ">
          <span class="flag big">{r.flag ?? ''}</span>
          <span class="champ-name">{rowLabel(r)}</span>
          <Score value={r.score} />
        </div>
      ))}
    </main>
  );
}

/** Экранный QR (US-306): крупный код, ссылка текстом, обратный отсчёт и счётчик. Код всегда тёмный на белом, с тихой зоной. */
function Qr({ m, at }: { m: BoardMessage; at: number }) {
  const qr = m.qr!;
  const { size, d } = useMemo(() => qrPath(qr.url), [qr.url]);
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    if (!qr.closeAt) return;
    const id = setInterval(() => setNow(Date.now()), 250);
    return () => clearInterval(id);
  }, [qr.closeAt]);
  const left = qr.closeAt ? remainingMs(qr.closeAt, m.ts, at, now) : null;
  return (
    <main class="center qrscreen">
      <div class="kicker">{qr.caption ?? 'Голосуйте с телефона · Scan to vote'}</div>
      <svg class="qrcode" viewBox={`0 0 ${size} ${size}`} shape-rendering="crispEdges" role="img" aria-label={qr.url}>
        <rect width={size} height={size} fill="#fff" />
        <path d={d} fill="#000" />
      </svg>
      <div class="qrurl">{qr.url.replace(/^https?:\/\//, '')}</div>
      <div class="qrmeta">
        {left !== null && <span class={`timer${left <= 10_000 ? ' hot' : ''}`}>{left > 0 ? `Осталось ${clock(left)}` : 'Время вышло'}</span>}
        {qr.voted !== null && <span class="voted">Проголосовало: {qr.voted}</span>}
      </div>
    </main>
  );
}

export function App() {
  const [st, setSt] = useState<BoardState>(initialState);
  useEffect(() => connect('/api/stream', {
    onMessage: (m) => setSt((s) => applyMessage(s, m)),
    onOpen: () => setSt((s) => setLink(s, s.msg ? 'live' : 'connecting')),
    onLost: () => setSt((s) => setLink(s, 'lost')),
  }), []);

  const v = viewOf(st.msg);
  let body;
  if (v === 'black') body = <div class="black" />;
  else if (v === 'emergency') body = <main class="center"><div class="kicker">Технический перерыв</div><h1>Скоро продолжим</h1></main>;
  else if (v === 'winner' && st.msg) body = <Winner m={st.msg} />;
  else if (v === 'qr' && st.msg) body = <Qr m={st.msg} at={st.at} />;
  else if (v === 'board' && st.msg) body = <Board m={st.msg} />;
  else body = <main class="center"><h1 class="logo">{TITLE}</h1></main>;

  return (
    <div class="stage">
      {body}
      {(DEBUG || st.link === 'lost') && v !== 'black' && (
        <div class={`link ${st.link}`}>{st.link === 'lost' ? 'нет связи' : st.link}{DEBUG && st.msg ? ` · seq ${st.msg.seq}` : ''}</div>
      )}
    </div>
  );
}
