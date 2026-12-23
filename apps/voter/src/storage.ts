export interface KV {
  getItem(k: string): string | null;
  setItem(k: string, v: string): void;
  removeItem(k: string): void;
}

export interface Draft {
  eventId: string;
  picks: string[];
  /** Фиксируется при первой отправке и не меняется при повторах (идемпотентность, US-109). */
  voteId?: string;
  sentAt?: string;
  /** Бюллетень принят сервером. */
  done?: { votedCount: number | null };
}

const DEVICE_KEY = 'wv.deviceId';
const draftKey = (eventId: string) => `wv.draft.${eventId}`;

export const uuid = (): string =>
  typeof crypto !== 'undefined' && 'randomUUID' in crypto
    ? crypto.randomUUID()
    : '10000000-1000-4000-8000-100000000000'.replace(/[018]/g, (c) =>
        (Number(c) ^ (Math.random() * 256 & (15 >> (Number(c) / 4)))).toString(16));

export function getDeviceId(kv: KV): string {
  let id = kv.getItem(DEVICE_KEY);
  if (!id || id.length < 8) {
    id = uuid();
    kv.setItem(DEVICE_KEY, id);
  }
  return id;
}

export function loadDraft(kv: KV, eventId: string): Draft | null {
  try {
    const raw = kv.getItem(draftKey(eventId));
    const d = raw ? (JSON.parse(raw) as Draft) : null;
    return d && d.eventId === eventId && Array.isArray(d.picks) ? d : null;
  } catch {
    return null;
  }
}

export function saveDraft(kv: KV, d: Draft): void {
  try {
    kv.setItem(draftKey(d.eventId), JSON.stringify(d));
  } catch {
    /* хранилище недоступно (приватный режим): работаем без черновика */
  }
}
