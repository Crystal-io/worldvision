export type Scene = 'idle' | 'intro' | 'board' | 'fight' | 'finale' | 'winner' | 'emergency' | 'blackout' | 'qr';
export type Overlay = 'freeze' | 'blackout' | 'emergency' | null;

export interface Row {
  code: string;
  rank: number;
  score: number;
  name: string | null;
  photoUrl: string | null;
  flag?: string;
}

export interface BoardMessage {
  type: 'snapshot' | 'frame';
  seq: number;
  ts: string;
  mode: 'real' | 'equalize';
  phase: 'live' | 'finale';
  scene: Scene;
  overlay: Overlay;
  finaleT: number | null;
  banner: string | null;
  qr: { url: string; closeAt: string | null; voted: number | null; caption: string | null } | null;
  /** Сколько строк показывать крупно; остальные листаются. */
  topN: number;
  rows: Row[];
}

export type Link = 'connecting' | 'live' | 'lost';

export interface BoardState {
  msg: BoardMessage | null;
  /** Когда (по часам экрана, мс) получено последнее сообщение — для сдвига часов относительно сервера. */
  at: number;
  link: Link;
}
