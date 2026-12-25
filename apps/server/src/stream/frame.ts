import { display, rankCounts, type PointCounts, type PresentationConfig } from '@worldvision/engine';
import { contestantPhotoUrl } from '../event/service.js';
import type { CodeCounts, EventView } from '../event/types.js';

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

/** Экранный QR (US-306): ссылка постоянная, `?c=` — только предвыбор участника (BR-14). */
export interface QrInfo {
  url: string;
  /** Плановое закрытие окна для обратного отсчёта (ISO); null — таймера нет. */
  closeAt: string | null;
  /** «Проголосовало N», если включено в конфиге; иначе null. */
  voted: number | null;
  /** Двуязычная подпись под QR: `texts[locale].qrCaption` по каждому языку из `locales`, иначе дефолт. */
  caption: string | null;
}

/** На случай, если в конфиге нет ни locales, ни texts.*.qrCaption — подпись должна быть всегда. */
const DEFAULT_QR_CAPTION: Record<string, string> = { ru: 'Голосуйте с телефона', en: 'Scan to vote' };

export function qrCaption(cfg: Record<string, any>): string | null {
  const locales: string[] = Array.isArray(cfg.locales) && cfg.locales.length ? cfg.locales : ['ru', 'en'];
  const parts = locales
    .map((loc) => (typeof cfg.texts?.[loc]?.qrCaption === 'string' && cfg.texts[loc].qrCaption ? cfg.texts[loc].qrCaption : DEFAULT_QR_CAPTION[loc]))
    .filter((x): x is string => typeof x === 'string' && x.length > 0);
  return parts.length ? parts.join(' · ') : null;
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
  qr: QrInfo | null;
  /** Сколько строк показывать крупно (`scoreboard.topN`), остальные листаются (S-25). */
  topN: number;
  rows: Row[];
}

/** Если topN не задан: больше десяти строк из зала уже не читаются. */
export const DEFAULT_TOP_N = 10;

export interface FinaleState {
  startedAtMs: number;
  durationMs: number;
  /** raw на момент старта: голоса после старта табло не меняют (ARCHITECTURE §5). */
  rawAtStart: Record<string, number>;
  target?: number;
}

export interface BoardState {
  scene: Scene;
  overlay: Overlay;
  finale: FinaleState | null;
  /** Плановое закрытие окна (мс, часы сервера) для таймера на экране QR. */
  closeAtMs?: number | null;
  /** Участник для предвыбора в QR (?c=). */
  qrCode?: string | null;
}

/** Сырые суммы по code. */
export function totalsByCode(counts: CodeCounts): Record<string, number> {
  const out: Record<string, number> = {};
  for (const [code, m] of counts) {
    let s = 0;
    for (const [p, n] of m) s += p * n;
    out[code] = s;
  }
  return out;
}

export interface FrameBody extends Omit<BoardMessage, 'type' | 'seq' | 'ts'> {}

/** Чистая сборка тела кадра: raw → display (движок) → строки с рангами. */
export function buildFrameBody(
  view: EventView,
  counts: CodeCounts,
  state: BoardState,
  nowMs: number,
  photoBaseUrl?: string,
  qrEnv?: { publicUrl: string; voted: number | null },
): FrameBody {
  const cfg = view.config ?? {};
  const equalize = cfg.features?.equalize === true;
  const ids = view.contestants.map((c) => c.code);
  const ranked = rankCounts(ids, counts as PointCounts); // порядок и места по сырым баллам
  const raw = totalsByCode(counts);

  const inFinale = equalize && state.finale !== null;
  let finaleT: number | null = null;
  let scores: Record<string, number>;
  let phase: 'live' | 'finale' = 'live';

  if (inFinale) {
    const f = state.finale!;
    phase = 'finale';
    finaleT = Math.min(1, Math.max(0, (nowMs - f.startedAtMs) / f.durationMs));
    const base = ids.map((id) => f.rawAtStart[id] ?? 0);
    const pc: PresentationConfig = {
      equalize: true,
      strategy: cfg.equalize?.strategy ?? 'converge_to_max',
      ...(f.target !== undefined ? { target: f.target } : cfg.equalize?.target != null ? { target: cfg.equalize.target } : {}),
    };
    const shown = display(base, 'finale', finaleT, pc);
    scores = Object.fromEntries(ids.map((id, i) => [id, shown[i]!]));
  } else {
    scores = Object.fromEntries(ids.map((id) => [id, raw[id] ?? 0]));
  }

  const byCode = new Map(view.contestants.map((c) => [c.code, c]));
  // В финале порядок строк фиксируем по raw на старте, места считаем по показываемым баллам.
  const order = inFinale
    ? [...ids].sort((a, b) => (state.finale!.rawAtStart[b] ?? 0) - (state.finale!.rawAtStart[a] ?? 0) || (a < b ? -1 : 1))
    : ranked.map((r) => r.contestantId);
  const placeOf = new Map(ranked.map((r) => [r.contestantId, r.place]));

  const rows: Row[] = order.map((code, i) => {
    const c = byCode.get(code)!;
    let rank: number;
    if (inFinale) {
      // конкурентное ранжирование по показываемому счёту
      const higher = ids.filter((o) => scores[o]! > scores[code]!).length;
      rank = higher + 1;
    } else {
      rank = placeOf.get(code) ?? i + 1;
    }
    return {
      code,
      rank,
      score: scores[code]!,
      name: c.nameConsent ? c.name : null,
      photoUrl: contestantPhotoUrl(c, photoBaseUrl),
      ...(c.flag ? { flag: c.flag } : {}),
    };
  });

  const bannerCfg = cfg.equalize?.banner;
  const banner = inFinale && bannerCfg ? (typeof bannerCfg === 'string' ? bannerCfg : bannerCfg[cfg.locales?.[0] ?? 'ru'] ?? Object.values<string>(bannerCfg)[0] ?? null) : null;

  return {
    mode: equalize ? 'equalize' : 'real',
    phase,
    scene: state.scene,
    overlay: state.overlay,
    finaleT,
    banner,
    qr: state.scene === 'qr' && qrEnv ? buildQr(view, state, qrEnv) : null,
    topN: cfg.scoreboard?.topN ?? DEFAULT_TOP_N,
    rows,
  };
}

export function voteUrl(publicUrl: string, code: string | null | undefined): string {
  const base = publicUrl.replace(/\/+$/, '') + '/';
  return code ? `${base}?c=${encodeURIComponent(code)}` : base;
}

function buildQr(view: EventView, state: BoardState, env: { publicUrl: string; voted: number | null }): QrInfo {
  const code = state.qrCode && view.contestants.some((c) => c.code === state.qrCode) ? state.qrCode : null;
  const open = view.windowStatus === 'open';
  return {
    url: voteUrl(env.publicUrl, code),
    closeAt: open && state.closeAtMs ? new Date(state.closeAtMs).toISOString() : null,
    voted: view.config.display?.qrShowVoted === true ? env.voted : null,
    caption: qrCaption(view.config ?? {}),
  };
}
