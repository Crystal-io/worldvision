import { flagEmoji, isCountryCode } from '@worldvision/countries';
import { PURPOSES, type ConsentInput, type ContestantInput, type ContestantPatch, type Purpose } from './types.js';

const CODE = /^[A-Za-z0-9_-]{1,16}$/;
const COUNTRY = /^[A-Z]{2}$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const PHOTO_KEY = /^[A-Za-z0-9][A-Za-z0-9._/-]{0,199}$/;

type R<T> = { ok: true; value: T } | { ok: false; error: string };

/** Настоящая дата, не из будущего и не раньше 1906 года (нижняя граница есть и в схеме). */
export function isBirthDate(v: string, today: Date = new Date()): boolean {
  if (!DATE.test(v)) return false;
  const d = new Date(`${v}T00:00:00Z`);
  if (Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== v) return false; // 2012-02-31 → не дата
  const max = new Date(`${today.toISOString().slice(0, 10)}T00:00:00Z`);
  return d <= max && v >= '1906-01-01';
}

/** Полных лет на дату (по умолчанию — сегодня); null, если даты рождения нет. */
export function ageAt(birthDate: string | null, today: Date = new Date()): number | null {
  if (!birthDate || !DATE.test(birthDate)) return null;
  const [y, m, d] = birthDate.split('-').map(Number) as [number, number, number];
  const ty = today.getUTCFullYear(); const tm = today.getUTCMonth() + 1; const td = today.getUTCDate();
  return ty - y - (tm < m || (tm === m && td < d) ? 1 : 0);
}
const bad = (error: string): { ok: false; error: string } => ({ ok: false, error });
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

/** Проверяет одно поле; undefined — поля нет. */
function field(o: Record<string, unknown>, k: string): R<unknown> | null {
  if (!(k in o) || o[k] === undefined) return null;
  const v = o[k];
  switch (k) {
    case 'code': return typeof v === 'string' && CODE.test(v) ? { ok: true, value: v } : bad('code: 1–16 символов A–Z, a–z, 0–9, _ -');
    // Регистр не приводим: API строгий, разбор пользовательского ввода (регистр, названия) — дело админки.
    case 'country': return typeof v === 'string' && COUNTRY.test(v) && isCountryCode(v)
      ? { ok: true, value: v }
      : bad('country: код страны из списка ISO 3166-1 alpha-2 заглавными (например, UA)');
    case 'birthDate': return v === null || (typeof v === 'string' && isBirthDate(v)) ? { ok: true, value: v } : bad('birthDate: дата рождения вида 2012-04-25 (не из будущего) или null');
    case 'name': {
      const n = typeof v === 'string' ? v.trim() : '';
      return n.length >= 1 && n.length <= 80 ? { ok: true, value: n } : bad('name: от 1 до 80 символов');
    }
    case 'order': return Number.isInteger(v) && (v as number) >= 0 && (v as number) <= 10_000 ? { ok: true, value: v } : bad('order: целое от 0 до 10000');
    case 'photoKey': return v === null || (typeof v === 'string' && PHOTO_KEY.test(v) && !v.includes('..')) ? { ok: true, value: v } : bad('photoKey: путь вида photos/ua.jpg без «..» или null');
    case 'flag': return v === null || (typeof v === 'string' && v.length >= 1 && v.length <= 16) ? { ok: true, value: v } : bad('flag: до 16 символов (эмодзи) или null');
    case 'active': return typeof v === 'boolean' ? { ok: true, value: v } : bad('active: true или false');
    default: return null;
  }
}

const KEYS = ['code', 'country', 'name', 'birthDate', 'order', 'photoKey', 'flag', 'active'] as const;

export function parseContestantInput(raw: unknown): R<ContestantInput> {
  if (!isObj(raw)) return bad('Ожидался объект участника');
  const out: Record<string, unknown> = { birthDate: null, photoKey: null, flag: null, active: true };
  for (const k of ['code', 'country', 'name', 'order'] as const) {
    if (!(k in raw)) return bad(`${k}: обязательное поле`);
  }
  for (const k of KEYS) {
    const r = field(raw, k);
    if (r === null) continue;
    if (!r.ok) return r;
    out[k] = r.value;
  }
  // Флаг — производное от страны: отдельно его не ведём, иначе списки расходятся (флаг одной страны у другой).
  if (out.flag === null) out.flag = flagEmoji(out.country as string);
  return { ok: true, value: out as unknown as ContestantInput };
}

export function parseContestantPatch(raw: unknown): R<ContestantPatch> {
  if (!isObj(raw)) return bad('Ожидался объект');
  const out: Record<string, unknown> = {};
  for (const k of KEYS) {
    const r = field(raw, k);
    if (r === null) continue;
    if (!r.ok) return r;
    out[k] = r.value;
  }
  if (out.country !== undefined && out.flag === undefined) out.flag = flagEmoji(out.country as string); // сменили страну — флаг едет следом
  return Object.keys(out).length ? { ok: true, value: out as ContestantPatch } : bad('Нет полей для изменения');
}

/** Поля, меняющие состав и порядок списка зрителя: только пока окно не открывалось. */
export const STRUCTURAL: readonly (keyof ContestantInput)[] = ['code', 'country', 'order', 'active'];

export function parseConsent(raw: unknown, now: Date): R<ConsentInput> {
  if (!isObj(raw)) return bad('Ожидался объект');
  if (typeof raw.purpose !== 'string' || !(PURPOSES as readonly string[]).includes(raw.purpose)) return bad('purpose: name_country | photo | media | archive');
  if (typeof raw.granted !== 'boolean') return bad('granted: true или false');
  const textVersion = typeof raw.textVersion === 'string' ? raw.textVersion.trim() : '';
  if (textVersion.length < 1 || textVersion.length > 40) return bad('textVersion: версия показанного текста (1–40 символов)');
  const method = typeof raw.method === 'string' ? raw.method.trim() : '';
  // CN-04: без способа подтверждения родительских прав согласие «действующим» стать не может; для отзыва способ тоже фиксируем
  if (method.length < 2 || method.length > 60) return bad('method: способ подтверждения (2–60 символов)');
  let proofRef: string | null = null;
  if (raw.proofRef !== undefined && raw.proofRef !== null) {
    if (typeof raw.proofRef !== 'string' || raw.proofRef.length > 300) return bad('proofRef: ссылка на документ до 300 символов');
    proofRef = raw.proofRef.trim() || null;
  }
  let expiresAt: Date | null = null;
  if (raw.expiresAt !== undefined && raw.expiresAt !== null) {
    const d = typeof raw.expiresAt === 'string' ? new Date(raw.expiresAt) : null;
    if (!d || Number.isNaN(d.getTime())) return bad('expiresAt: дата в формате ISO 8601');
    if (raw.granted && d <= now) return bad('expiresAt: срок действия согласия уже прошёл');
    expiresAt = d;
  }
  return { ok: true, value: { purpose: raw.purpose as Purpose, granted: raw.granted, textVersion, method, proofRef, expiresAt } };
}
