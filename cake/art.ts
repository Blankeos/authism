/**
 * The auth layer cake, drawn in code. Everything here is plain geometry that
 * returns SVG markup, so the README stills and the web version share one cake.
 *
 * Sponge is your stack. Jam is auth: it sits between every layer and runs
 * down the middle of all of them.
 */

export type Theme = 'light' | 'dark';
export type LayerId = 'page' | 'routes' | 'ways' | 'sessions' | 'database';

export interface Layer {
  id: LayerId;
  name: string;
  /** The one line shown when the layer is picked. */
  line: string;
  sponge: string;
  pore: string;
  crumb: string;
  ink: string;
}

export const LAYERS: Layer[] = [
  { id: 'page', name: 'Page', line: 'What people see: a form and a button.', sponge: '#f7e3b9', pore: '#dcb77a', crumb: '#fff3d6', ink: '#43241a' },
  { id: 'routes', name: 'Routes', line: 'Check the request. Set the cookie.', sponge: '#f1d29b', pore: '#d0a05c', crumb: '#fde8bf', ink: '#43241a' },
  { id: 'ways', name: 'Ways in', line: 'Password, Google, GitHub or an email link.', sponge: '#e9c083', pore: '#c18b48', crumb: '#f8d9a6', ink: '#3d2017' },
  { id: 'sessions', name: 'Sessions', line: 'One for each device. Delete it to sign out.', sponge: '#dba968', pore: '#b07736', crumb: '#efc78e', ink: '#371b12' },
  { id: 'database', name: 'Database', line: 'Users, accounts and sessions, in your tables.', sponge: '#5f3828', pore: '#43241a', crumb: '#7d4e39', ink: '#fdeed3' },
];

export const JAM = { base: '#b4213f', deep: '#8a1230', shine: '#e2607a' };
export const CREAM = { base: '#fff6e6', shade: '#eedcc0', line: '#d9c19b' };

export interface PlateColors {
  top: string;
  rim: string;
  under: string;
}

export const PLATE: Record<Theme, PlateColors> = {
  light: { top: '#e3e9e6', rim: '#f4f7f5', under: '#c3cecb' },
  dark: { top: '#46524f', rim: '#66746f', under: '#2f3937' },
};

/** Cake measurements, in SVG units. */
export const C = { left: 40, right: 680, mid: 360, slab: 88, depth: 62, core: 50, lane: 21 };

/** Small seeded random, so the crumbs land in the same place every time. */
function rng(seed: number) {
  let s = seed;
  return () => {
    s = (s + 0x6d2b79f5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const n = (v: number) => String(Math.round(v * 10) / 10);

/** A soft hand-cut line through points, as smooth curve commands. */
function through(points: [number, number][]) {
  let d = '';
  for (let i = 0; i < points.length - 1; i++) {
    const p0 = points[i - 1] ?? points[i];
    const p1 = points[i];
    const p2 = points[i + 1];
    const p3 = points[i + 2] ?? p2;
    d += `C${n(p1[0] + (p2[0] - p0[0]) / 6)} ${n(p1[1] + (p2[1] - p0[1]) / 6)} ${n(p2[0] - (p3[0] - p1[0]) / 6)} ${n(p2[1] - (p3[1] - p1[1]) / 6)} ${n(p2[0])} ${n(p2[1])}`;
  }
  return d;
}

/** Points along a level edge that wanders a little, as a knife leaves it. */
function edge(r: () => number, from: number, to: number, y: number, wobble: number, step = 40) {
  const count = Math.max(2, Math.round(Math.abs(to - from) / step));
  return Array.from({ length: count + 1 }, (_, i): [number, number] => [
    from + ((to - from) * i) / count,
    y + (i === 0 || i === count ? 0 : (r() - 0.5) * 2 * wobble),
  ]);
}

/** Half a disc seen from above: the top of a cake that was cut in half. */
const disc = (y: number, inset = 0, flat = 0) =>
  `M${C.left + inset} ${n(y)}A${n((C.right - C.left) / 2 - inset)} ${n(C.depth - inset * 0.35 - flat)} 0 0 1 ${C.right - inset} ${n(y)}Z`;

function crumbs(r: () => number, layer: Layer, y0: number, y1: number) {
  let pores = '';
  let lights = '';
  for (let i = 0; i < 250; i++) {
    const x = C.left + 24 + r() * (C.right - C.left - 48);
    const y = y0 + 6 + r() * (y1 - y0 - 14);
    const w = 1.5 + r() ** 3.5 * 5.5;
    const h = w * (0.5 + r() * 0.35);
    const light = r() > 0.62;
    if (Math.abs(x - C.mid) < C.core + 10 || y + h * 1.5 > y1 - 9) continue;
    // Keep the crumb fine behind the name.
    if (w > 2.6 && x < 250 && y > y1 - 66 && y < y1 - 18) continue;
    const hole = `M${n(x - w)} ${n(y)}c0${n(-h * 1.3)} ${n(w * 1.7)}${n(-h * 1.5)} ${n(w * 2)}${n(-h * 0.1)}c${n(w * 0.1)} ${n(h * 1.3)} ${n(-w * 1.8)} ${n(h * 1.6)} ${n(-w * 2)} ${n(h * 0.1)}z`;
    if (light) lights += hole;
    else pores += hole;
  }
  return `<path d="${pores}" fill="${layer.pore}" opacity=".6"/><path d="${lights}" fill="${layer.crumb}" opacity=".9"/>`;
}

export type Write = (text: string, x: number, y: number, size: number, fill: string, anchor?: 'start' | 'middle') => string;

const GITHUB =
  'M12 .5a11.5 11.5 0 0 0-3.64 22.41c.58.1.79-.25.79-.55v-2.1c-3.2.7-3.88-1.37-3.88-1.37-.52-1.33-1.28-1.69-1.28-1.69-1.05-.71.08-.7.08-.7 1.16.08 1.77 1.19 1.77 1.19 1.03 1.77 2.7 1.26 3.36.96.1-.75.4-1.26.73-1.55-2.55-.29-5.24-1.28-5.24-5.69 0-1.26.45-2.28 1.19-3.09-.12-.29-.52-1.46.11-3.05 0 0 .97-.31 3.17 1.18a11 11 0 0 1 5.77 0c2.2-1.49 3.16-1.18 3.16-1.18.63 1.59.23 2.76.11 3.05.74.81 1.19 1.83 1.19 3.09 0 4.42-2.7 5.4-5.26 5.68.41.36.78 1.06.78 2.14v3.17c0 .31.21.67.8.55A11.5 11.5 0 0 0 12 .5Z';
const GOOGLE =
  'M12.2 10.2v3.9h5.5c-.25 1.45-1.7 4.2-5.5 4.2a6.3 6.3 0 1 1 0-12.6c1.9 0 3.15.8 3.87 1.5l2.95-2.85A10.3 10.3 0 0 0 12.2 1.5a10.5 10.5 0 1 0 0 21c6.05 0 10.1-4.25 10.1-10.25 0-.7-.08-1.4-.2-2.05z';

/** What is baked into the right half of each layer. */
function filling(layer: Layer, y: number, write: Write) {
  const m = y + C.slab / 2;
  const plaque = (x: number, w: number, h: number, radius = h / 2) =>
    `<rect x="${x}" y="${n(m - h / 2 + 2)}" width="${w}" height="${h}" rx="${radius}" fill="${layer.pore}" opacity=".7"/><rect x="${x}" y="${n(m - h / 2)}" width="${w}" height="${h}" rx="${radius}" fill="${CREAM.base}"/>`;
  const ink = '#43241a';
  switch (layer.id) {
    case 'page':
      return plaque(478, 126, 44) + write('Sign in', 541, m + 8, 24, ink, 'middle');
    case 'routes':
      return plaque(467, 148, 44, 9) + write('/sign-in', 541, m + 8, 24, ink, 'middle');
    case 'ways': {
      const at = [450, 509, 568, 627];
      const mark = (d: string, x: number) => `<path d="${d}" fill="${ink}" transform="translate(${x - 13.2} ${n(m - 13.2)}) scale(1.1)"/>`;
      return (
        at.map((x) => plaque(x - 23, 46, 46)).join('') +
        `<rect x="${at[0] - 15}" y="${m - 9}" width="30" height="18" rx="4" fill="none" stroke="${ink}" stroke-width="2.6"/>` +
        [-7.5, 0, 7.5].map((dx) => `<circle cx="${at[0] + dx}" cy="${m}" r="2.4" fill="${ink}"/>`).join('') +
        mark(GOOGLE, at[1]) +
        mark(GITHUB, at[2]) +
        `<path d="M${at[3] - 13} ${m - 9}h26v18h-26zl13 10.5l13-10.5" fill="none" stroke="${ink}" stroke-width="2.6" stroke-linejoin="round"/>`
      );
    }
    case 'sessions':
      return (
        // A laptop, a tablet and a phone, each holding its own cookie.
        `<g fill="${CREAM.base}" stroke="${ink}" stroke-width="2.6" stroke-linejoin="round" stroke-linecap="round"><rect x="455" y="${m - 18}" width="52" height="32" rx="4"/><path d="M446 ${m + 19}h70"/><rect x="549" y="${m - 21}" width="31" height="42" rx="5"/><rect x="613" y="${m - 19}" width="21" height="38" rx="5"/></g>` +
        cookie(481, m - 2, 11) +
        cookie(564.5, m, 11) +
        cookie(623.5, m, 7)
      );
    case 'database': {
      const grid = (x: number) =>
        `<rect x="${x}" y="${m - 21}" width="58" height="42" rx="4" fill="none" stroke="${layer.ink}" stroke-width="2.6"/><path d="M${x} ${m - 8}h58M${x} ${m + 6.5}h58M${x + 21} ${m - 8}v29" fill="none" stroke="${layer.ink}" stroke-width="2.2"/>`;
      return grid(438) + grid(512) + grid(586);
    }
  }
}

/** The jam running down the middle of one layer, flaring where it meets a seam. */
function core(y: number, last: boolean) {
  const l = C.mid - C.core;
  const r = C.mid + C.core;
  const b = y + C.slab;
  const foot = last
    ? `C${r} ${y + 62} ${r - 14} ${b - 13} ${C.mid} ${b - 13}C${l + 14} ${b - 13} ${l} ${y + 62} ${l} ${y + 40}`
    : `C${r} ${b - 24} ${r + 4} ${b - 8} ${r + 26} ${b + 1}H${l - 26}C${l - 4} ${b - 8} ${l} ${b - 24} ${l} ${y + 40}`;
  return `<path d="M${l - 40} ${y + 4}H${r + 40}C${r + 12} ${y + 12} ${r} ${y + 22} ${r} ${y + 40}${foot}C${l} ${y + 22} ${l - 12} ${y + 12} ${l - 40} ${y + 4}Z" fill="${JAM.base}"/>`;
}

/** The way down (left) and the way back up (right), for the length of one layer. */
function lanes(y0: number, y1: number, turn: boolean) {
  const a = C.mid - C.lane;
  const b = C.mid + C.lane;
  const d = turn
    ? `M${a} ${y0}V${y1 - C.lane}A${C.lane} ${C.lane} 0 0 0 ${b} ${y1 - C.lane}V${y0}`
    : `M${a} ${y0}V${y1}M${b} ${y0}V${y1}`;
  return `<path d="${d}" fill="none" stroke="${CREAM.base}" stroke-width="3.5" stroke-linecap="round" stroke-dasharray=".1 11"/>`;
}

/** Which way each lane goes: down on the left, up on the right. */
function headings(y: number) {
  const a = C.mid - C.lane;
  const b = C.mid + C.lane;
  return `<path d="M${a} ${y - 9}v18M${b} ${y - 9}v18" stroke="${JAM.base}" stroke-width="12"/><path d="M${a - 7} ${y - 4}l7 8 7-8M${b - 7} ${y + 4}l7-8 7 8" fill="none" stroke="${CREAM.base}" stroke-width="3.5" stroke-linecap="round" stroke-linejoin="round"/>`;
}

/** How far the jam stretches up behind the layer above, for when they part. */
const STRETCH = 74;

export function slab(index: number, y: number, write: Write) {
  const layer = LAYERS[index];
  const r = rng(41 + index * 17);
  const top = index === 0;
  const last = index === LAYERS.length - 1;
  const b = y + C.slab;
  let out = '';

  // The top of the layer, seen from above.
  if (top) {
    out += `<path d="${disc(y)}" fill="${CREAM.base}"/><path d="M${C.left} ${y}A320 ${C.depth} 0 0 1 ${C.right} ${y}" fill="none" stroke="${CREAM.shade}" stroke-width="2"/>`;
  } else {
    out += `<path d="${disc(y)}" fill="${CREAM.shade}"/><path d="${disc(y + 1, 14)}" fill="${JAM.base}"/>`;
    out += `<path d="M118 ${y - 20}C190 ${y - 44} 270 ${y - 50} 330 ${y - 51}" fill="none" stroke="${JAM.shine}" stroke-width="4" stroke-linecap="round" opacity=".7"/>`;
    // Jam strands that stretch when the layer above lifts.
    out += `<path d="M${C.mid - 58} ${y + 8}C${C.mid - 34} ${y - 12} ${C.mid - 36} ${y - STRETCH + 22} ${C.mid - 58} ${y - STRETCH}H${C.mid + 58}C${C.mid + 36} ${y - STRETCH + 22} ${C.mid + 34} ${y - 12} ${C.mid + 58} ${y + 8}Z" fill="${JAM.base}"/>`;
    out += lanes(y - 71.5, y, false);
  }

  // The cut face, with a thin baked crust and cream spread underneath.
  const crust = edge(r, C.right, C.left, b - 6, 1.6);
  out += `<path d="M${C.left} ${y}H${C.right}V${b}H${C.left}Z" fill="${last ? layer.sponge : CREAM.base}"/>`;
  out += `<path d="M${C.left} ${y}H${C.right}V${b - 6}${through(crust)}Z" fill="${layer.pore}"/>`;
  out += `<path d="M${C.left} ${y}H${C.right}V${b - 9}${through(crust.map(([x, v]) => [x, v - 3]))}Z" fill="${layer.sponge}"/>`;
  out += crumbs(r, layer, y + (top ? 24 : 16), b);
  // Icing down both sides.
  out += `<path d="M${C.left} ${y}h14C${C.left + 17} ${y + 30} ${C.left + 11} ${y + 58} ${C.left + 14} ${b}H${C.left}ZM${C.right} ${y}h-14C${C.right - 17} ${y + 30} ${C.right - 11} ${y + 58} ${C.right - 14} ${b}H${C.right}Z" fill="${CREAM.base}"/><path d="M${C.left + 1} ${y}V${b}M${C.right - 1} ${y}V${b}" stroke="${CREAM.shade}" stroke-width="2"/>`;

  if (top) {
    // Icing on top, with the jam welling up through it.
    out += `<path d="M${C.left} ${y - 1}H${C.right}V${y + 18}${through(edge(r, C.right, C.left, y + 18, 2.5, 52))}Z" fill="${CREAM.base}"/>`;
    out += `<path d="M${C.left + 1} ${y + 20}V${y}H${C.right - 1}V${y + 20}" fill="none" stroke="${CREAM.shade}" stroke-width="2"/>`;
    out += core(y + 0.5, last);
    out += `<path d="M${C.mid - 128} ${y - 16}C${C.mid - 126} ${y - 46} ${C.mid + 112} ${y - 50} ${C.mid + 128} ${y - 18}C${C.mid + 134} ${y - 2} ${C.mid + 104} ${y + 3} ${C.mid + 76} ${y + 8}H${C.mid - 82}C${C.mid - 108} ${y + 3} ${C.mid - 130} ${y} ${C.mid - 128} ${y - 16}Z" fill="${JAM.base}"/>`;
    out += `<path d="M${C.mid - 106} ${y - 24}C${C.mid - 92} ${y - 34} ${C.mid - 60} ${y - 37} ${C.mid - 30} ${y - 38}" fill="none" stroke="${JAM.shine}" stroke-width="4" stroke-linecap="round" opacity=".8"/>`;
    out += write('Auth', C.mid, y - 1, 34, CREAM.base, 'middle');
  } else {
    // Jam in the seam.
    out += `<path d="M${C.left + 14} ${y - 1}H${C.right - 14}V${y + 11}${through(edge(r, C.right - 14, C.left + 14, y + 11, 3.2, 34))}Z" fill="${JAM.base}"/>`;
    out += core(y, last);
    const from = C.left + 34 + r() * 40;
    const to = C.mid + 96 + r() * 50;
    out += `<path d="M${n(from)} ${y + 4}h${n(90 + r() * 70)}M${n(to)} ${y + 4}h${n(40 + r() * 50)}" stroke="${JAM.shine}" stroke-width="2.5" stroke-linecap="round" opacity=".6"/>`;
  }
  out += lanes(y + (top ? 71.5 : 5.5), last ? b - 28 : b, last);
  if (!top && !last) out += headings(y + 44);
  out += write(layer.name, 76, y + C.slab / 2 + (top ? 19 : 17), 34, layer.ink);
  out += filling(layer, top ? y + 8 : y + 5, write);
  return out;
}

/** A biscuit: the session cookie, on its way back. */
export function cookie(x: number, y: number, size = 21) {
  const k = size / 21;
  const chips = [[-8, -5, 3.4], [5, -9, 2.8], [2, 2, 3.6], [-6, 8, 3], [11, 4, 2.8]];
  return `<g transform="translate(${n(x)} ${n(y)}) scale(${n(k * 100)}e-2)"><path d="M0-21C8-22 14-17 18-11 23-3 21 6 16 13 10 20 1 22-7 20-16 17-22 9-21-1-20-12-11-20 0-21Z" fill="#c98a45"/><path d="M0-19C8-20 13-15 16-10 20-3 19 5 14 11 8 17 0 18-7 17-15 14-19 7-19-1-18-11-10-18 0-19Z" fill="#e3ad66"/>${chips.map(([cx, cy, cr]) => `<circle cx="${cx}" cy="${cy}" r="${cr}" fill="#5a2f1f"/>`).join('')}</g>`;
}

/** A sign-in on its way down: a key pressed into a pearl of icing. */
export function pearl(x: number, y: number) {
  return `<g transform="translate(${n(x)} ${n(y)})"><circle r="18" fill="${JAM.deep}"/><circle cy="-1.5" r="17.5" fill="${CREAM.base}"/><g transform="translate(0 -1.5) rotate(45)" fill="none" stroke="#43241a" stroke-width="3.2" stroke-linecap="round" stroke-linejoin="round"><circle cy="-6" r="5"/><path d="M0-1v12.5M0 11h4.5M0 6h3.5"/></g></g>`;
}

export function plate(y: number, p: PlateColors) {
  return `<path d="M272 ${y + 22}h176l22 46c-60 12-160 12-220 0z" fill="${p.under}"/><ellipse cx="360" cy="${y + 11}" rx="352" ry="25" fill="${p.under}"/><ellipse cx="360" cy="${y + 5}" rx="352" ry="24" fill="${p.rim}"/><ellipse cx="360" cy="${y + 4}" rx="338" ry="20" fill="${p.top}"/>`;
}
