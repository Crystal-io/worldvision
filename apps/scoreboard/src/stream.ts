import { parseMessage, backoffMs } from './logic';
import type { BoardMessage } from './types';

export interface StreamHandlers {
  onMessage(m: BoardMessage): void;
  onOpen(): void;
  onLost(): void;
}

/** Тишина дольше этого = связь потеряна (heartbeat идёт каждые 15 с). */
export const SILENCE_MS = 40_000;

/** Подключение к /api/stream с ручным переподключением и сторожем тишины. Возвращает функцию остановки. */
export function connect(url: string, h: StreamHandlers): () => void {
  let es: EventSource | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let watchdog: ReturnType<typeof setTimeout> | undefined;
  let attempt = 0;
  let stopped = false;

  const arm = () => {
    clearTimeout(watchdog);
    watchdog = setTimeout(() => { h.onLost(); reopen(); }, SILENCE_MS);
  };
  const reopen = () => {
    es?.close();
    es = null;
    if (stopped) return;
    clearTimeout(timer);
    timer = setTimeout(open, backoffMs(attempt++));
  };
  const open = () => {
    if (stopped) return;
    const src = new EventSource(url);
    es = src;
    src.onopen = () => { attempt = 0; arm(); h.onOpen(); };
    src.onerror = () => { h.onLost(); if (src.readyState === EventSource.CLOSED) reopen(); };
    for (const t of ['snapshot', 'frame'] as const) {
      src.addEventListener(t, (ev) => {
        arm();
        const m = parseMessage(t, (ev as MessageEvent<string>).data);
        if (m) h.onMessage(m);
      });
    }
    // heartbeat приходит комментарием — событий нет, поэтому следим и за open; ловим именованный heartbeat, если он есть
    src.addEventListener('heartbeat', arm);
  };
  open();
  return () => { stopped = true; clearTimeout(timer); clearTimeout(watchdog); es?.close(); };
}
