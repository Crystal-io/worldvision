import type { EventStore, EventView } from '../event/types.js';
import { buildFrameBody, totalsByCode, type BoardMessage, type BoardState, type FrameBody, type Overlay, type Row, type Scene } from './frame.js';

export interface HubOptions {
  events: EventStore;
  photoBaseUrl?: string;
  /** Публичный адрес приложения зрителя (то, что зашито в QR). */
  publicUrl?: string;
  /** Период сборки кадров, мс (ARCHITECTURE §6: 100–250). */
  tickMs?: number;
  /** Как часто обновлять агрегат из БД даже без новых голосов (карантин, правки), мс. */
  refreshMs?: number;
  /** Как часто обновлять описание события (участники, конфиг), мс. */
  viewRefreshMs?: number;
  /** Максимум одновременных подключений табло. */
  maxSubscribers?: number;
  now?: () => number;
}

export type Send = (msg: BoardMessage) => void;

/**
 * Хаб кадров табло: один источник правды для всех подключённых экранов (табло, OBS, пульт).
 * Работает, пока есть подписчики; без них таймеров нет.
 */
export class StreamHub {
  private readonly subs = new Set<Send>();
  private timer: ReturnType<typeof setInterval> | null = null;
  private seq = 0;
  private lastKey = '';
  private last: BoardMessage | null = null;
  private view: EventView | null = null;
  private viewAt = -Infinity;
  private counts: Awaited<ReturnType<EventStore['getPointCounts']>> = new Map();
  private countsAt = -Infinity;
  private dirty = true;
  private busy = false;
  private frozenRows: Row[] | null = null;
  readonly state: BoardState = { scene: 'board', overlay: null, finale: null, closeAtMs: null, qrCode: null };
  private voted: number | null = null;

  private readonly tickMs: number;
  private readonly refreshMs: number;
  private readonly viewRefreshMs: number;
  private readonly max: number;
  private readonly now: () => number;

  constructor(private readonly o: HubOptions) {
    this.tickMs = o.tickMs ?? 200;
    this.refreshMs = o.refreshMs ?? 5000;
    this.viewRefreshMs = o.viewRefreshMs ?? 2000;
    this.max = o.maxSubscribers ?? 50;
    this.now = o.now ?? Date.now;
  }

  get subscribers(): number { return this.subs.size; }
  get currentSeq(): number { return this.seq; }

  /** Подключить экран. null — достигнут лимит. Первым сообщением уходит snapshot. */
  async subscribe(send: Send): Promise<(() => void) | null> {
    if (this.subs.size >= this.max) return null;
    this.subs.add(send);
    if (!this.timer) {
      this.timer = setInterval(() => void this.tick(), this.tickMs);
      this.timer.unref?.();
    }
    const snap = await this.compose(true);
    if (snap && this.subs.has(send)) send(snap);
    return () => {
      this.subs.delete(send);
      if (this.subs.size === 0 && this.timer) { clearInterval(this.timer); this.timer = null; }
    };
  }

  /** Пришёл новый бюллетень (или изменился карантин): пересчитать на ближайшем тике. */
  markDirty(): void { this.dirty = true; }

  setScene(scene: Scene): void { this.state.scene = scene; this.dirty = true; }

  setOverlay(overlay: Overlay): void {
    if (overlay === 'freeze' && this.state.overlay !== 'freeze') this.freezeNext = true;
    if (overlay !== 'freeze' && this.state.overlay === 'freeze') this.frozenRows = null;
    this.state.overlay = overlay;
  }
  private freezeNext = false;

  /** Запуск финала: фиксирует raw на этот момент. Проверки режима и окна — на стороне маршрута пульта. */
  async startFinale(durationSec: number, target?: number): Promise<void> {
    await this.load(true);
    this.state.finale = {
      startedAtMs: this.now(),
      durationMs: Math.max(1, durationSec) * 1000,
      rawAtStart: totalsByCode(this.counts),
      ...(target !== undefined ? { target } : {}),
    };
    this.state.scene = 'finale';
  }

  resetFinale(): void { this.state.finale = null; }

  /** Смена статуса события: сцена, оверлей, финал, таймер и предвыбор прошлого события не должны переехать в новое. */
  resetState(): void {
    Object.assign(this.state, { scene: 'board', overlay: null, finale: null, closeAtMs: null, qrCode: null });
    this.frozenRows = null;
    this.invalidate();
  }

  /** Описание события или участники изменились: перечитать на ближайшем тике. */
  invalidate(): void { this.viewAt = -Infinity; this.dirty = true; }

  /** Плановое закрытие окна для таймера на экране QR; null — убрать. */
  setCloseAt(ms: number | null): void { this.state.closeAtMs = ms; }

  /** Предвыбор участника в QR (?c=); null — общий QR. */
  setQrCode(code: string | null): void { this.state.qrCode = code; }

  /** Для пульта: описание события, сырые суммы и то, что показывает табло прямо сейчас. */
  async inspect(): Promise<{ view: EventView; raw: Record<string, number>; rows: Row[]; body: FrameBody } | null> {
    const view = await this.load(true);
    if (!view) return null;
    const body = buildFrameBody(view, this.counts, this.state, this.now(), this.o.photoBaseUrl, this.qrEnv());
    const rows = this.state.overlay === 'freeze' && this.frozenRows ? this.frozenRows : body.rows;
    return { view, raw: totalsByCode(this.counts), rows, body };
  }

  private qrEnv() { return { publicUrl: this.o.publicUrl ?? 'http://localhost:5173', voted: this.voted }; }

  private async load(force = false): Promise<EventView | null> {
    const t = this.now();
    if (force || t - this.viewAt >= this.viewRefreshMs) {
      this.view = await this.o.events.getEventView();
      this.viewAt = t;
    }
    if (this.view && (force || this.dirty || t - this.countsAt >= this.refreshMs)) {
      this.counts = await this.o.events.getPointCounts(this.view);
      this.voted = this.state.scene === 'qr' && this.view.config.display?.qrShowVoted === true
        ? (await this.o.events.getBallotStats(this.view)).ballots : null;
      this.countsAt = t;
      this.dirty = false;
    }
    return this.view;
  }

  private async compose(snapshot: boolean): Promise<BoardMessage | null> {
    const view = await this.load(snapshot);
    if (!view) return null;
    const nowMs = this.now();
    let body: FrameBody = buildFrameBody(view, this.counts, this.state, nowMs, this.o.photoBaseUrl, this.qrEnv());
    if (this.state.overlay === 'freeze') {
      if (this.freezeNext || !this.frozenRows) { this.frozenRows = body.rows; this.freezeNext = false; }
      body = { ...body, rows: this.frozenRows };
    }
    const key = JSON.stringify(body);
    if (key === this.lastKey && this.last) {
      // ничего не изменилось: тик молчит, новому подписчику отдаём текущий кадр как snapshot без нового seq
      return snapshot ? { ...this.last, type: 'snapshot', ts: new Date(nowMs).toISOString() } : null;
    }
    this.lastKey = key;
    this.seq += 1;
    this.last = { type: snapshot ? 'snapshot' : 'frame', seq: this.seq, ts: new Date(nowMs).toISOString(), ...body };
    return this.last;
  }

  /** Один шаг рассылки; публичный для тестов. */
  async tick(): Promise<void> {
    if (this.busy || this.subs.size === 0) return;
    this.busy = true;
    try {
      const msg = await this.compose(false);
      if (msg) for (const s of [...this.subs]) s(msg);
    } catch {
      // сбой БД не должен ронять процесс: следующий тик повторит; табло остаётся на последнем кадре
    } finally {
      this.busy = false;
    }
  }
}
