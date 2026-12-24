import { describe, expect, it } from 'vitest';
import * as jsqrModule from 'jsqr';
import { qrCardsHtml, qrCardsPerSheet, qrModules, qrPath, qrSvg } from '../src/index.js';

// jsqr — CommonJS: в зависимости от загрузчика функция лежит в default или в самом модуле
const jsQR = ((jsqrModule as any).default ?? jsqrModule) as (d: Uint8ClampedArray, w: number, h: number) => { data: string } | null;

/** Рисуем матрицу в пиксели так же, как её увидит камера, и расшифровываем независимым декодером. */
function decode(text: string, scale = 6, ecl: 'L' | 'M' | 'Q' | 'H' = 'M'): string | null {
  const m = qrModules(text, ecl);
  const margin = 4;
  const side = (m.length + margin * 2) * scale;
  const px = new Uint8ClampedArray(side * side * 4).fill(255);
  for (let y = 0; y < side; y++) {
    for (let x = 0; x < side; x++) {
      const r = Math.floor(y / scale) - margin, c = Math.floor(x / scale) - margin;
      if (m[r]?.[c]) { const i = (y * side + x) * 4; px[i] = px[i + 1] = px[i + 2] = 0; }
    }
  }
  return jsQR(px, side, side)?.data ?? null;
}

describe('qr', () => {
  it('ссылки читаются независимым декодером (туда и обратно)', () => {
    for (const url of ['https://vote.example.org/', 'https://vote.example.org/?c=UA', 'https://v.kachiki.dev/?c=GE', 'http://localhost:5173/?c=a%20b%26c', 'https://голос.рф/?c=Ж']) {
      expect(decode(url), url).toBe(url);
    }
  });
  it('все уровни коррекции читаются', () => {
    for (const e of ['L', 'M', 'Q', 'H'] as const) expect(decode('https://vote.example.org/?c=UA', 6, e)).toBe('https://vote.example.org/?c=UA');
  });
  it('матрица квадратная, с позиционными метками в трёх углах', () => {
    const m = qrModules('https://vote.example.org/');
    const n = m.length;
    expect(m.every((r: boolean[]) => r.length === n)).toBe(true);
    for (const [r, c] of [[0, 0], [0, n - 7], [n - 7, 0]] as const) {
      expect(m[r]![c]).toBe(true); expect(m[r + 3]![c + 3]).toBe(true); expect(m[r + 1]![c + 1]).toBe(false);
    }
  });
  it('короткая ссылка — небольшая версия (крупные модули читаются издалека)', () => {
    expect(qrModules('https://vote.example.org/').length).toBeLessThanOrEqual(33); // версия ≤ 4
  });
  it('path: тихая зона 4 модуля, ни одного модуля вне поля', () => {
    const { size, d } = qrPath('https://vote.example.org/');
    const nums = [...d.matchAll(/M(\d+) (\d+)h(\d+)v1h-\d+z/g)].map((x) => [Number(x[1]), Number(x[2]), Number(x[3])] as const);
    expect(nums.length).toBeGreaterThan(50);
    expect(Math.min(...nums.map((n) => n[0]))).toBeGreaterThanOrEqual(4);
    expect(Math.max(...nums.map((n) => n[0] + n[2]))).toBeLessThanOrEqual(size - 4);
  });
  it('svg: самостоятельный, с белым фоном; заголовок очищается', () => {
    const s = qrSvg('https://vote.example.org/', { title: 'Vote <x>' });
    expect(s.startsWith('<svg xmlns=')).toBe(true);
    expect(s).toContain('fill="#fff"');
    expect(s).toContain('<title>Vote x</title>');
  });
  it('карточки на A4: размер влияет на число карточек на листе', () => {
    expect(qrCardsPerSheet(70)).toBeGreaterThan(qrCardsPerSheet(100));
    expect(qrCardsPerSheet(50)).toBeGreaterThan(qrCardsPerSheet(70));
    expect(qrCardsPerSheet(70)).toBeGreaterThanOrEqual(1);
  });
  it('печатный лист: нужное число карточек, подпись и имя события экранированы', () => {
    const html = qrCardsHtml({ url: 'https://vote.example.org/', eventName: 'WorldVision <2026>', caption: 'Голосуйте · Vote', sizeMm: 70, count: 3 });
    expect(html.match(/class="card"/g)?.length).toBe(3);
    expect(html).toContain('WorldVision &lt;2026&gt;');
    expect(html).toContain('Голосуйте · Vote');
    expect(html).toContain('@page { size: A4;');
  });
  it('печатный лист: по умолчанию заполняет лист A4 целиком', () => {
    const html = qrCardsHtml({ url: 'https://vote.example.org/', sizeMm: 70 });
    expect(html.match(/class="card"/g)?.length).toBe(qrCardsPerSheet(70));
  });
});
