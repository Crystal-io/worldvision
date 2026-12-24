import type { ApiResult, AuditItem, BallotItem, ChainCheck, ControlState, Me } from './types';
import { filenameFrom, type ExportKind } from './logic';

async function call<T>(method: 'GET' | 'POST' | 'PATCH' | 'PUT', path: string, body?: unknown): Promise<ApiResult<T>> {
  try {
    const res = await fetch(`/api/${path}`, {
      method,
      credentials: 'same-origin', // сессия — HttpOnly cookie, из JS её не видно
      headers: body !== undefined ? { 'Content-Type': 'application/json' } : {},
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    const text = await res.text();
    let json: any = null;
    try { json = text ? JSON.parse(text) : null; } catch { /* не JSON */ }
    if (res.ok) return { ok: true, data: json as T };
    return { ok: false, status: res.status, code: json?.code ?? 'error', message: json?.message ?? `Ошибка ${res.status}`, ...(Array.isArray(json?.errors) ? { errors: json.errors } : {}) };
  } catch {
    return { ok: false, status: 0, code: 'network', message: 'Нет связи с сервером' };
  }
}

/** Выгрузка — файл, а не JSON: ответ забираем целиком и отдаём браузеру с именем от сервера. */
export async function exportFile(kind: ExportKind): Promise<ApiResult<{ blob: Blob; filename: string }>> {
  try {
    const res = await fetch(`/api/admin/export?kind=${kind}`, { credentials: 'same-origin' });
    if (!res.ok) {
      const text = await res.text();
      let json: any = null;
      try { json = text ? JSON.parse(text) : null; } catch { /* не JSON */ }
      return { ok: false, status: res.status, code: json?.code ?? 'error', message: json?.message ?? `Ошибка ${res.status}` };
    }
    return { ok: true, data: { blob: await res.blob(), filename: filenameFrom(res.headers.get('content-disposition'), `${kind}.txt`) } };
  } catch {
    return { ok: false, status: 0, code: 'network', message: 'Нет связи с сервером' };
  }
}

export const login = (username: string, password: string, code: string) => call<Me>('POST', 'auth/login', { username, password, code });
export const logout = () => call<unknown>('POST', 'auth/logout', {});
export const me = () => call<Me>('GET', 'auth/me');

export const getState = () => call<ControlState>('GET', 'control/state');
export const windowAction = (a: 'open' | 'close') => call<unknown>('POST', `control/window/${a}`, { confirmed: true });
export const setScene = (scene: string) => call<unknown>('POST', 'control/scene', { scene });
export const setOverlay = (overlay: string, on: boolean) => call<unknown>('POST', 'control/overlay', { overlay, on });
export const startFinale = (targetOverride?: number) =>
  call<unknown>('POST', 'control/finale/start', { confirmed: true, confirmedTwice: true, ...(targetOverride !== undefined ? { targetOverride } : {}) });
export const resetFinale = () => call<unknown>('POST', 'control/finale/reset', { confirmed: true });
export const getBallots = (onlyQuarantined: boolean) =>
  call<{ items: BallotItem[] }>('GET', `control/ballots?limit=40${onlyQuarantined ? '&quarantined=1' : ''}`);
export const quarantine = (ballotIds: string[], quarantined: boolean, reason: string, approvedBy?: string) =>
  call<{ changed: number; requested: number }>('POST', 'control/quarantine', { ballotIds, quarantined, reason, ...(approvedBy ? { approvedBy } : {}) });
export const getAudit = () => call<{ items: AuditItem[] }>('GET', 'control/audit?limit=30');
export const chainCheck = () => call<ChainCheck>('GET', 'control/chain-check');

import type { AdminContestant, ConfigVersion, ConsentLogItem, EventDetail, EventSummary, NewContestant, Purpose, UploadedPhoto } from './types';
const ev = (id?: string | null) => (id ? `?event=${id}` : '');
export const adminList = (event?: string | null) => call<{ event: { id: string; name: string; status: string }; windowStatus: 'not_open' | 'open' | 'closed'; items: AdminContestant[] }>('GET', `admin/contestants${ev(event)}`);
export const adminCreate = (items: NewContestant[], event?: string | null) => call<{ items: AdminContestant[] }>('POST', `admin/contestants${ev(event)}`, items);
export const adminPatch = (id: string, patch: Partial<NewContestant> & { active?: boolean }, event?: string | null) => call<AdminContestant>('PATCH', `admin/contestants/${id}${ev(event)}`, patch);
export const adminConsent = (id: string, c: { purpose: Purpose; granted: boolean; textVersion: string; method: string; proofRef?: string; expiresAt?: string }, event?: string | null) =>
  call<unknown>('POST', `admin/contestants/${id}/consents${ev(event)}`, c);
export const adminConsents = (id: string, event?: string | null) => call<{ items: ConsentLogItem[] }>('GET', `admin/contestants/${id}/consents${ev(event)}`);
export const adminErase = (id: string, event?: string | null) => call<{ ok: true }>('POST', `admin/contestants/${id}/erase${ev(event)}`, {});

/**
 * Загрузка фотографии: тело запроса — сам файл (сервер не разбирает multipart).
 * Возвращает ключ, который потом сохраняется участнику в photoKey.
 */
export async function uploadPhoto(file: File): Promise<ApiResult<UploadedPhoto>> {
  if (file.size > 5 * 1024 * 1024) return { ok: false, status: 0, code: 'too_large', message: 'Файл больше 5 МБ: уменьшите фотографию' };
  try {
    const res = await fetch('/api/admin/photos', { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': file.type }, body: file });
    const text = await res.text();
    let json: any = null;
    try { json = text ? JSON.parse(text) : null; } catch { /* не JSON */ }
    if (res.ok) return { ok: true, data: json as UploadedPhoto };
    return { ok: false, status: res.status, code: json?.code ?? 'error', message: json?.message ?? (res.status === 413 ? 'Файл больше 5 МБ' : `Ошибка ${res.status}`) };
  } catch {
    return { ok: false, status: 0, code: 'network', message: 'Нет связи с сервером' };
  }
}

export const eventsList = () => call<{ workingEventId: string | null; items: EventSummary[] }>('GET', 'admin/events');
export const eventCreate = (name: string) => call<EventDetail>('POST', 'admin/events', { name });
export const eventGet = (id: string) => call<EventDetail>('GET', `admin/events/${id}`);
export const eventRename = (id: string, name: string) => call<EventDetail>('PATCH', `admin/events/${id}`, { name });
export const eventSaveConfig = (id: string, baseVersion: number, config: unknown) =>
  call<{ version: number; status: string; config: Record<string, any> }>('PUT', `admin/events/${id}/config?baseVersion=${baseVersion}`, config);
export const eventVersions = (id: string) => call<{ items: ConfigVersion[] }>('GET', `admin/events/${id}/config/versions`);
export const eventStatus = (id: string, to: string, confirmedTwice: boolean) =>
  call<EventDetail>('POST', `admin/events/${id}/status`, { to, confirmed: true, ...(confirmedTwice ? { confirmedTwice: true } : {}) });

export const setTimer = (seconds: number | null) => call<{ closeAt: string | null }>('POST', 'control/window/timer', { seconds });
export const setQr = (code: string | null) => call<{ code: string | null; url: string }>('POST', 'control/qr', { code });
