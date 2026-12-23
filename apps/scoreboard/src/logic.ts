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
