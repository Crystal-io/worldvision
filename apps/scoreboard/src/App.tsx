import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { qrPath } from '@worldvision/qr';
import { PAGE_MS, applyMessage, clock, initialState, isTogether, layout, mosaic, moves, points, rotate, shuffle, remainingMs, rowLabel, setLink, viewOf, winners, type Move } from './logic';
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

function Line({ r, index, move }: { r: Row; index?: number; move?: Move }) {
  return (
    <li class={`row${r.rank <= 3 ? ` top top${r.rank}` : ''}${move ? ` ${move}` : ''}`} style={index === undefined ? undefined : { '--i': index }}>
      <span class="rank">{r.rank}</span>
      {r.flag && <span class="flag">{r.flag}</span>}
      {r.photoUrl ? <img class="photo" src={r.photoUrl} alt="" /> : <span class="photo ph" />}
      <span class="name">{rowLabel(r)}</span>
      <Score value={r.score} />
    </li>
  );
}

/** Подсветка перестановок: стрелка «вверх/вниз» держится пару секунд после смены места. */
function useMoves(rows: Row[]): Map<string, Move> {
  const ranks = useRef(new Map<string, number>());
  const [shown, setShown] = useState(new Map<string, Move>());
  const timer = useRef<ReturnType<typeof setTimeout>>();
  useEffect(() => {
    const changed = moves(ranks.current, rows);
    ranks.current = new Map(rows.map((r) => [r.code, r.rank]));
    if (!changed.size) return;
    setShown(changed);
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setShown(new Map()), 2000);
  }, [rows]);
  useEffect(() => () => clearTimeout(timer.current), []);
  return shown;
}

/**
 * Первые topN — крупно, остальные листаются внизу. В финале листать нельзя: при «уравнивании»
 * все должны быть видны разом, поэтому весь список ложится сеткой.
 */
function Board({ m }: { m: BoardMessage }) {
  const [tick, setTick] = useState(0);
  useEffect(() => {
    const id = setInterval(() => setTick((t) => t + 1), PAGE_MS);
    return () => clearInterval(id);
  }, []);
  const moved = useMoves(m.rows);
  const all = m.phase === 'finale' && m.rows.length > m.topN;
  const { top, rest, page, pages } = layout(m.rows, all ? undefined : m.topN, tick);
  return (
    <main class={`board${all ? ' all' : pages ? ' paged' : ''}`} style={{ '--n': top.length, '--lines': Math.ceil(top.length / 4) }}>
      <header>
        <h1>{TITLE}</h1>
        {m.banner && <div class="banner">{m.banner}</div>}
      </header>
      <ol class="rows">{top.map((r, i) => <Line key={r.code} r={r} index={i} move={moved.get(r.code)} />)}</ol>
      {pages > 0 && (
        <section class="rest">
          <ol key={page}>{rest.map((r) => <Line key={r.code} r={r} move={moved.get(r.code)} />)}</ol>
          <div class="pager">{page + 1} / {pages}</div>
        </section>
      )}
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

/** «Хоровод»: раз в SWAP_MS часть участников гаснет на FADE_MS и появляется на местах друг друга. */
const SWAP_MS = 1800;
const FADE_MS = 700;
const SWAP_SHARE = 0.12;

/**
 * Финал «все вместе»: не таблица, а равные круги без мест и чисел. Места случайны и всё время
 * меняются, поэтому никто не стоит «выше» или «первым». Общий балл написан один раз.
 */
function Together({ m }: { m: BoardMessage }) {
  // Порядок строк с сервера — по сырым баллам: его нельзя переносить на экран.
  const rows = useMemo(() => [...m.rows].sort((a, b) => (a.code < b.code ? -1 : 1)), [m.rows]);
  const { cols, lines, slots } = useMemo(() => mosaic(rows.length), [rows.length]);
  const [seats, setSeats] = useState(() => shuffle(rows.map((_, i) => i)));
  const [hidden, setHidden] = useState(new Set<number>());
  useEffect(() => {
    const everyone = rows.map((_, i) => i);
    setSeats(shuffle(everyone));
    let later: ReturnType<typeof setTimeout>;
    const id = setInterval(() => {
      const moving = shuffle(everyone).slice(0, Math.max(2, Math.round(everyone.length * SWAP_SHARE)));
      setHidden(new Set(moving));
      later = setTimeout(() => {
        setSeats((s) => rotate(s, moving));
        setHidden(new Set());
      }, FADE_MS);
    }, SWAP_MS);
    return () => { clearInterval(id); clearTimeout(later); };
  }, [rows.length]);
  return (
    <main class="together" style={{ '--cols': cols, '--lines': lines }}>
      <header>
        <h1>{m.banner ?? TITLE}</h1>
        <p>У каждого {points(rows[0]!.score)}</p>
      </header>
      <ul>
        {rows.map((r, i) => {
          const s = slots[seats[i] ?? i]!;
          return (
            <li key={r.code} class={hidden.has(i) ? 'away' : ''} style={{ left: `${s.x}%`, top: `${s.y}%` }}>
              <div class="bob" style={{ animationDelay: `${-(i % 13) * 0.45}s` }}>
                {r.photoUrl ? <img src={r.photoUrl} alt="" /> : <span class="disc">{r.flag ?? rowLabel(r).slice(0, 1)}</span>}
                <span class="who">{rowLabel(r)}</span>
              </div>
            </li>
          );
        })}
      </ul>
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
  // Когда все равны, победитель — каждый: и табло, и сцена победителя показывают «хоровод».
  else if ((v === 'board' || v === 'winner') && st.msg && isTogether(st.msg)) body = <Together m={st.msg} />;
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
