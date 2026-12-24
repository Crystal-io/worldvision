import qrcode from 'qrcode-generator';

// По умолчанию библиотека кодирует символы как Latin-1 и молча портит всё, что вне ASCII; нужен UTF-8.
qrcode.stringToBytes = qrcode.stringToBytesFuncs['UTF-8']!;

/** Уровень коррекции ошибок. M (~15%) — запас на блики и износ карточки, при этом код не слишком плотный для скана с расстояния. */
export type Ecl = 'L' | 'M' | 'Q' | 'H';

/** Матрица модулей QR: true — тёмный. Версия подбирается автоматически, текст — UTF-8. */
export function qrModules(text: string, ecl: Ecl = 'M'): boolean[][] {
  const q = qrcode(0, ecl);
  q.addData(text, 'Byte');
  q.make();
  const n = q.getModuleCount();
  return Array.from({ length: n }, (_, r) => Array.from({ length: n }, (_, c) => q.isDark(r, c)));
}

export interface QrPath {
  /** Сторона в модулях вместе с тихой зоной. */
  size: number;
  /** Контур всех тёмных модулей одной командой path (для viewBox 0 0 size size). */
  d: string;
}

/** Тихая зона по стандарту — 4 модуля: без неё многие сканеры не находят код. */
export function qrPath(text: string, ecl: Ecl = 'M', margin = 4): QrPath {
  const m = qrModules(text, ecl);
  let d = '';
  for (let r = 0; r < m.length; r++) {
    const row = m[r]!;
    let c = 0;
    while (c < row.length) {
      if (!row[c]) { c++; continue; }
      let e = c;
      while (e < row.length && row[e]) e++;
      d += `M${c + margin} ${r + margin}h${e - c}v1h${-(e - c)}z`; // подряд идущие модули — одним прямоугольником
      c = e;
    }
  }
  return { size: m.length + margin * 2, d };
}

/** Самостоятельный SVG (светлый фон, тёмные модули) — для печати карточек и скачивания. */
export function qrSvg(text: string, opts: { ecl?: Ecl; margin?: number; title?: string } = {}): string {
  const { size, d } = qrPath(text, opts.ecl ?? 'M', opts.margin ?? 4);
  const title = opts.title ? `<title>${opts.title.replace(/[<>&"]/g, '')}</title>` : '';
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${size} ${size}" shape-rendering="crispEdges" role="img">${title}<rect width="${size}" height="${size}" fill="#fff"/><path d="${d}" fill="#000"/></svg>`;
}

function escHtml(s: string): string {
  return s.replace(/[<>&"]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;' })[c]!);
}

export interface QrCardsOptions {
  /** Постоянная ссылка (без `?c=`, D-08) — одна и та же на всех карточках. */
  url: string;
  /** Подпись события над QR (например, название конкурса). */
  eventName?: string;
  /** Двуязычная подпись под QR («Голосуйте с телефона · Scan to vote»). */
  caption?: string;
  /** Сторона карточки в мм вместе с полями под обрезку. По умолчанию 70 мм — читается с расстояния стола. */
  sizeMm?: number;
  /** Сколько карточек напечатать; по умолчанию — сколько влезает на один лист A4 этого размера. */
  count?: number;
  ecl?: Ecl;
}

/** Сколько карточек заданного размера влезает на один лист A4 (поля 10 мм, зазор 4 мм). */
export function qrCardsPerSheet(sizeMm: number): number {
  const step = sizeMm + 4;
  const cols = Math.max(1, Math.floor((190 + 4) / step));
  const rows = Math.max(1, Math.floor((277 + 4) / step));
  return cols * rows;
}

/**
 * Печатная страница с карточками для столов (S-23): сетка одинаковых карточек на листах A4
 * с пунктирной линией обрезки, тот же постоянный QR, что и на экране. Открывается в новой вкладке
 * и печатается через диалог браузера («Сохранить как PDF») — без серверных зависимостей на PDF.
 */
export function qrCardsHtml(opts: QrCardsOptions): string {
  const { url, eventName = '', caption = '', sizeMm = 70, ecl = 'M' } = opts;
  const count = opts.count ?? qrCardsPerSheet(sizeMm);
  const svg = qrSvg(url, { ecl, title: eventName || 'WorldVision' });
  const nameSize = Math.max(9, sizeMm * 0.13).toFixed(1);
  const capSize = Math.max(6, sizeMm * 0.075).toFixed(1);
  const card = `<div class="card" style="width:${sizeMm}mm;height:${sizeMm}mm">
    ${eventName ? `<div class="name" style="font-size:${nameSize}pt">${escHtml(eventName)}</div>` : ''}
    <div class="qr">${svg}</div>
    ${caption ? `<div class="cap" style="font-size:${capSize}pt">${escHtml(caption)}</div>` : ''}
  </div>`;
  return `<!doctype html>
<html lang="ru"><head><meta charset="utf-8" />
<title>${escHtml(eventName || 'WorldVision')} — QR</title>
<style>
  @page { size: A4; margin: 10mm; }
  * { box-sizing: border-box; }
  body { margin: 0; font-family: -apple-system, 'Segoe UI', Roboto, Arial, sans-serif; background: #fff; }
  .sheet { display: flex; flex-wrap: wrap; gap: 4mm; }
  .card { border: 1px dashed #999; border-radius: 2mm; padding: 3mm; display: flex; flex-direction: column;
    align-items: center; justify-content: center; gap: 1.5mm; break-inside: avoid; page-break-inside: avoid; }
  .card .qr { flex: 1 1 auto; min-height: 0; width: 100%; display: flex; }
  .card .qr svg { width: 100%; height: 100%; }
  .card .name { font-weight: 700; text-align: center; }
  .card .cap { color: #333; text-align: center; }
  @media print { .card { border-style: solid; } }
</style></head>
<body>
  <div class="sheet">${Array.from({ length: Math.max(1, count) }, () => card).join('')}</div>
</body></html>`;
}
