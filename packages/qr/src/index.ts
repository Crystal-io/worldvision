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
