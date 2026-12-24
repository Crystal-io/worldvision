import { describe, it, expect } from 'vitest';
import { MemoryEventStore } from '../src/event/memory-store.js';
import { StreamHub } from '../src/stream/hub.js';
import { buildFrameBody, voteUrl, type BoardMessage } from '../src/stream/frame.js';
import { loadConfig } from '../src/config.js';
import type { EventView } from '../src/event/types.js';

const view = (windowStatus: EventView['windowStatus'] = 'open', config: Record<string, unknown> = {}): EventView => ({
  eventId: 'e', name: 'T', eventStatus: 'live', roundId: 'r', windowStatus, opensAt: null, closesAt: null, config: { locales: ['ru'], ...config },
  contestants: ['UA', 'AM'].map((code, i) => ({ code, country: code, name: code, photoKey: null, flag: null, order: i + 1, nameConsent: true, photoConsent: false })),
});
const base = { overlay: null, finale: null } as const;
const URL0 = 'https://vote.example.org';

describe('voteUrl', () => {
  it('постоянная ссылка без данных события; ?c= только как предвыбор', () => {
    expect(voteUrl(URL0, null)).toBe('https://vote.example.org/');
    expect(voteUrl(URL0 + '//', undefined)).toBe('https://vote.example.org/');
    expect(voteUrl(URL0, 'UA')).toBe('https://vote.example.org/?c=UA');
    expect(voteUrl(URL0, 'a b&c')).toBe('https://vote.example.org/?c=a%20b%26c');
  });
});

describe('кадр: экранный QR', () => {
  const frame = (scene: 'qr' | 'board', st: Partial<{ closeAtMs: number | null; qrCode: string | null }>, v = view(), voted: number | null = 7) =>
    buildFrameBody(v, new Map(), { ...base, scene, ...st }, 0, undefined, { publicUrl: URL0, voted });

  it('вне сцены QR данных QR в кадре нет', () => {
    expect(frame('board', {}).qr).toBeNull();
  });
  it('сцена QR: общая ссылка; предвыбор; неизвестный код игнорируется', () => {
    expect(frame('qr', {}).qr).toEqual({ url: 'https://vote.example.org/', closeAt: null, voted: null, caption: 'Голосуйте с телефона' });
    expect(frame('qr', { qrCode: 'UA' }).qr!.url).toBe('https://vote.example.org/?c=UA');
    expect(frame('qr', { qrCode: 'ZZ' }).qr!.url).toBe('https://vote.example.org/');
  });
  it('таймер только пока окно открыто', () => {
    const at = Date.parse('2026-12-24T20:00:00Z');
    expect(frame('qr', { closeAtMs: at }).qr!.closeAt).toBe('2026-12-24T20:00:00.000Z');
    expect(frame('qr', { closeAtMs: at }, view('closed')).qr!.closeAt).toBeNull();
    expect(frame('qr', { closeAtMs: at }, view('not_open')).qr!.closeAt).toBeNull();
  });
  it('счётчик «проголосовало» — только если включён в конфиге', () => {
    expect(frame('qr', {}, view('open', { display: { qrShowVoted: true } })).qr!.voted).toBe(7);
    expect(frame('qr', {}, view('open', { display: { qrShowVoted: false } })).qr!.voted).toBeNull();
  });
  it('подпись: встроенный дефолт по каждому языку из locales, без конфига', () => {
    expect(frame('qr', {}, view('open', { locales: ['ru', 'en'] })).qr!.caption).toBe('Голосуйте с телефона · Scan to vote');
    expect(frame('qr', {}, view('open', { locales: ['en'] })).qr!.caption).toBe('Scan to vote');
  });
  it('подпись: texts[locale].qrCaption переопределяет дефолт по языку', () => {
    const v = view('open', { locales: ['ru', 'en'], texts: { ru: { qrCaption: 'Сканируй и голосуй' } } });
    expect(frame('qr', {}, v).qr!.caption).toBe('Сканируй и голосуй · Scan to vote');
  });
});

describe('хаб: сцена QR', () => {
  it('счётчик берётся из БД при смене сцены, таймер и предвыбор доходят до экрана', async () => {
    const events = new MemoryEventStore(view('open', { display: { qrShowVoted: true } }));
    events.stats = { ballots: 42, quarantined: 3 };
    let t = 1_000_000;
    const hub = new StreamHub({ events, publicUrl: URL0, tickMs: 50, viewRefreshMs: 1, refreshMs: 1, now: () => t });
    const msgs: BoardMessage[] = [];
    const unsub = (await hub.subscribe((m) => msgs.push(m)))!;
    expect(msgs[0]!.qr).toBeNull();
    hub.setScene('qr');
    hub.setCloseAt(t + 60_000);
    hub.setQrCode('AM');
    await hub.tick();
    expect(msgs.at(-1)).toMatchObject({ scene: 'qr', qr: { url: 'https://vote.example.org/?c=AM', voted: 42 } });
    expect(Date.parse(msgs.at(-1)!.qr!.closeAt!)).toBe(t + 60_000);
    events.view = view('closed', { display: { qrShowVoted: true } });
    t += 10; // истёк кэш описания события
    await hub.tick();
    expect(msgs.at(-1)!.qr!.closeAt).toBeNull();
    unsub();
  });

  it('новый подписчик получает snapshot со свежим ts (для расчёта сдвига часов)', async () => {
    const events = new MemoryEventStore(view());
    let t = 1_000_000;
    const hub = new StreamHub({ events, publicUrl: URL0, viewRefreshMs: 1, refreshMs: 1, now: () => t });
    const a: BoardMessage[] = [];
    await hub.subscribe((m) => a.push(m));
    t += 60_000;
    const b: BoardMessage[] = [];
    await hub.subscribe((m) => b.push(m));
    expect(Date.parse(b[0]!.ts)).toBe(t);
    expect(b[0]!.seq).toBe(a[0]!.seq); // состояние то же, seq не растёт
  });
});

describe('конфиг PUBLIC_URL', () => {
  const env = (u?: string) => loadConfig({ DATABASE_URL: 'x', DEVICE_HASH_SECRET: 'secretsecret', TURNSTILE_SECRET: 't', ...(u !== undefined ? { PUBLIC_URL: u } : {}) });
  it('по умолчанию локальный; хвостовые слэши убираются', () => {
    expect(env().publicUrl).toBe('http://localhost:5173');
    expect(env('https://vote.example.org/').publicUrl).toBe('https://vote.example.org');
  });
  it('параметры, не-http и мусор отклоняются: QR постоянный', () => {
    expect(() => env('https://v.org/?event=1')).toThrow(/QR постоянный/);
    expect(() => env('https://v.org/#x')).toThrow();
    expect(() => env('ftp://v.org')).toThrow(/http/);
    expect(() => env('not a url')).toThrow(/PUBLIC_URL/);
  });
});
