/**
 * Writes cake-light.svg and cake-dark.svg into docs/[images], for the README and the docs. Words are turned into
 * outlines, because an SVG inside an <img> can't load a font.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import * as fontkit from 'fontkit';
import { C, LAYERS, PLATE, cookie, pearl, plate, slab, type Theme, type Write } from './art';

const file = Bun.resolveSync('@fontsource/figtree/files/figtree-latin-700-normal.woff2', import.meta.dir);
const font = fontkit.create(readFileSync(file)) as fontkit.Font;

const write: Write = (text, x, y, size, fill, anchor = 'start') => {
  const run = font.layout(text);
  const scale = size / font.unitsPerEm;
  let pen = anchor === 'middle' ? x - (run.advanceWidth * scale) / 2 : x;
  let d = '';
  run.glyphs.forEach((glyph, i) => {
    d += glyph.path.scale(scale, -scale).translate(pen, y).toSVG();
    pen += run.positions[i].xAdvance * scale;
  });
  return `<path d="${d.replace(/-?\d+\.\d+/g, (v) => String(Math.round(Number(v) * 10) / 10))}" fill="${fill}"/>`;
};

const WORDS: Record<Theme, { title: string; line: string }> = {
  light: { title: '#2b1a14', line: '#755443' },
  dark: { title: '#fdf3e3', line: '#d3b8a2' },
};

const TITLE = 'Auth runs through every layer.';
const LINE = 'And you own the recipe.';
const ALT = `A layer cake cut in half. The layers, top to bottom: ${LAYERS.map((l) => l.name).join(', ')}. Jam labelled Auth fills every seam and runs down the middle: a key goes down through it and a cookie comes back up.`;

for (const theme of ['light', 'dark'] as const) {
  const y = 200;
  let art = write(TITLE, C.mid, 54, 42, WORDS[theme].title, 'middle');
  art += write(LINE, C.mid, 94, 27, WORDS[theme].line, 'middle');
  art += plate(y + LAYERS.length * C.slab, PLATE[theme]);
  for (let i = LAYERS.length - 1; i >= 0; i--) art += slab(i, y + i * C.slab, write);
  art += pearl(C.mid - C.lane, y + 40) + cookie(C.mid + C.lane, y + 40, 18);
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 720 724" role="img" aria-labelledby="t d"><title id="t">${TITLE} ${LINE}</title><desc id="d">${ALT}</desc>${art}</svg>\n`;
  writeFileSync(new URL(`../docs/[images]/cake-${theme}.svg`, import.meta.url), svg);
  console.log(`cake-${theme}.svg ${(svg.length / 1024).toFixed(0)} KB`);
}
