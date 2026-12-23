export interface LimitDecision {
  allowed: boolean;
  /** Через сколько секунд можно повторить (для Retry-After); 0, если разрешено. */
  retryAfterSec: number;
}

/**
 * Лимитер со скользящим окном, в памяти процесса (один экземпляр сервера, Redis не используем).
 * Каждая проверка считается попыткой: отклонённые запросы окно не продлевают.
 */
export class SlidingWindowLimiter {
  private readonly hits = new Map<string, number[]>();
  private lastSweep = 0;

  constructor(
    private readonly limit: number,
    private readonly windowMs: number,
    private readonly now: () => number = Date.now,
  ) {}

  check(key: string): LimitDecision {
    const t = this.now();
    this.sweep(t);
    const from = t - this.windowMs;
    const list = (this.hits.get(key) ?? []).filter((x) => x > from);
    if (list.length >= this.limit) {
      this.hits.set(key, list);
      return { allowed: false, retryAfterSec: Math.max(1, Math.ceil((list[0]! + this.windowMs - t) / 1000)) };
    }
    list.push(t);
    this.hits.set(key, list);
    return { allowed: true, retryAfterSec: 0 };
  }

  /** Раз в окно удаляем устаревшие ключи, чтобы память не росла. */
  private sweep(t: number): void {
    if (t - this.lastSweep < this.windowMs) return;
    this.lastSweep = t;
    for (const [k, v] of this.hits) {
      if (v.length === 0 || v[v.length - 1]! <= t - this.windowMs) this.hits.delete(k);
    }
  }

  get size(): number {
    return this.hits.size;
  }
}

export interface Limits {
  ip: SlidingWindowLimiter;
  device: SlidingWindowLimiter;
}

export interface LimitSettings {
  perIpPerMin: number;
  perDevicePerMin: number;
}

/** Значения по умолчанию: perIpPerMin — из примера конфигурации ARCHITECTURE §9 (🟡, см. TQ-1). */
export const DEFAULT_LIMITS: LimitSettings = { perIpPerMin: 10, perDevicePerMin: 6 };

export function createLimits(s: LimitSettings = DEFAULT_LIMITS, now?: () => number): Limits {
  return {
    ip: new SlidingWindowLimiter(s.perIpPerMin, 60_000, now),
    device: new SlidingWindowLimiter(s.perDevicePerMin, 60_000, now),
  };
}
