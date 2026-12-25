import type { BoardMessage, BoardState, Row } from './types';

export const initialState: BoardState = { msg: null, at: 0, link: 'connecting' };

/** Разбор данных SSE; мусор → null (табло не падает). */
export function parseMessage(type: string, data: string): BoardMessage | null {
  if (type !== 'snapshot' && type !== 'frame') return null;
  try {
    const m = JSON.parse(data) as BoardMessage;
    if (!m || typeof m.seq !== 'number' || !Array.isArray(m.rows)) return null;
    return { ...m, type };
  } catch {
    return null;
  }
}

/** snapshot всегда заменяет состояние; frame — только если новее. */
export function applyMessage(state: BoardState, m: BoardMessage, at: number = Date.now()): BoardState {
  if (m.type === 'frame' && state.msg && m.seq <= state.msg.seq) return state;
  return { msg: m, at, link: 'live' };
}

export function setLink(state: BoardState, link: BoardState['link']): BoardState {
  return state.link === link ? state : { ...state, link };
}

/** Что показывать: чёрный экран/аварийный экран/табло. */
export type View = 'black' | 'emergency' | 'title' | 'board' | 'winner' | 'qr';

export function viewOf(m: BoardMessage | null): View {
  if (!m) return 'title';
  if (m.overlay === 'blackout' || m.scene === 'blackout') return 'black';
  if (m.overlay === 'emergency' || m.scene === 'emergency') return 'emergency';
  if (m.scene === 'idle' || m.scene === 'intro') return 'title';
  if (m.scene === 'winner') return 'winner';
  if (m.scene === 'qr' && m.qr) return 'qr';
  return 'board';
}

/** Подпись строки: имя при согласии, иначе код страны. */
export function rowLabel(r: Row): string {
  return r.name ?? r.code;
}

/** Победители (ничья за 1-е место → несколько). */
export function winners(rows: Row[]): Row[] {
  return rows.filter((r) => r.rank === 1);
}

/** Строк на странице остальных: две колонки по пять. */
export const PAGE_SIZE = 10;
/** Сколько держится страница остальных. */
export const PAGE_MS = 5000;

/**
 * Раскладка табло (S-25): первые topN — крупно, остальные — страницами по кругу.
 * page берётся по модулю, поэтому годится любой растущий счётчик.
 */
export function layout(rows: Row[], topN: number | undefined, page: number): { top: Row[]; rest: Row[]; page: number; pages: number } {
  const n = topN && topN > 0 ? topN : rows.length;
  const others = rows.slice(n);
  const pages = Math.ceil(others.length / PAGE_SIZE);
  const p = pages ? page % pages : 0;
  return { top: rows.slice(0, n), rest: others.slice(p * PAGE_SIZE, (p + 1) * PAGE_SIZE), page: p, pages };
}

export type Move = 'up' | 'down';

/** Кто поднялся и кто опустился по сравнению с прошлыми местами. */
export function moves(prev: ReadonlyMap<string, number>, rows: Row[]): Map<string, Move> {
  const out = new Map<string, Move>();
  for (const r of rows) {
    const was = prev.get(r.code);
    if (was !== undefined && was !== r.rank) out.set(r.code, r.rank < was ? 'up' : 'down');
  }
  return out;
}

/** Уравнивание закончено: у всех один балл, и порядка между участниками больше нет. */
export function isTogether(m: BoardMessage): boolean {
  return m.mode === 'equalize' && m.phase === 'finale' && m.finaleT === 1 && m.rows.length > 1;
}

/**
 * Места для «хоровода»: проценты от поля. Ряды смещены через один на полшага, чтобы не читались
 * столбцы; неполный последний ряд стоит по центру.
 */
export function mosaic(n: number): { cols: number; lines: number; slots: { x: number; y: number }[] } {
  const cols = Math.max(1, Math.ceil(Math.sqrt(n * 1.6)));
  const lines = Math.max(1, Math.ceil(n / cols));
  const step = 100 / (cols + 0.5);
  const slots = Array.from({ length: n }, (_, i) => {
    const line = Math.floor(i / cols);
    const inLine = Math.min(cols, n - line * cols);
    const shift = inLine === cols ? (line % 2) * 0.5 : (cols + 0.5 - inLine) / 2;
    return { x: (shift + (i % cols) + 0.5) * step, y: ((line + 0.5) * 100) / lines };
  });
  return { cols, lines, slots };
}

/** Случайная перестановка (Фишер — Йетс): кому какое место. */
export function shuffle<T>(items: readonly T[], random: () => number = Math.random): T[] {
  const out = [...items];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [out[i], out[j]] = [out[j]!, out[i]!];
  }
  return out;
}

/** Участники из moving передают свои места по кругу: каждый из них гарантированно переезжает. */
export function rotate(seats: readonly number[], moving: readonly number[]): number[] {
  const out = [...seats];
  moving.forEach((i, k) => { out[i] = seats[moving[(k + 1) % moving.length]!]!; });
  return out;
}

/** «1 балл», «2 балла», «5 баллов». */
export function points(n: number): string {
  const d = n % 10, h = n % 100;
  const word = d === 1 && h !== 11 ? 'балл' : d >= 2 && d <= 4 && (h < 12 || h > 14) ? 'балла' : 'баллов';
  return `${n} ${word}`;
}

/** Задержка переподключения: 1,2,4,8 с, не больше 8. */
export function backoffMs(attempt: number): number {
  return Math.min(8000, 1000 * 2 ** Math.max(0, attempt));
}

/**
 * Сколько мс осталось до закрытия окна. Часы экрана могут уходить от серверных, поэтому сдвиг считаем
 * по метке времени сообщения (ts — часы сервера) и моменту его получения.
 */
export function remainingMs(closeAt: string, msgTs: string, receivedAt: number, now: number): number {
  const skew = receivedAt - Date.parse(msgTs);
  return Date.parse(closeAt) - (now - skew);
}

/** «м:сс»; отрицательное время показываем как 0:00. */
export function clock(ms: number): string {
  const s = Math.max(0, Math.ceil(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}
