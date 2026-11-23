// 4-bit G2 image cards. Glyphs are monoline strokes on a cap height of 10 units,
// rasterised with distance-based anti-aliasing so large numerals stay thin and sharp.
export const IMAGE = { x: 288, y: 52, width: 272, height: 144 };

type Pt = [number, number];
interface Glyph { w: number; s: Pt[][] }

function arc(cx: number, cy: number, rx: number, ry: number, a0: number, a1: number): Pt[] {
  const n = Math.max(6, Math.ceil(Math.abs(a1 - a0) / 9));
  return Array.from({ length: n + 1 }, (_, i) => {
    const a = (a0 + (a1 - a0) * i / n) * Math.PI / 180;
    return [cx + rx * Math.cos(a), cy + ry * Math.sin(a)];
  });
}
const flip = (g: Glyph): Glyph => ({ w: g.w, s: g.s.map(line => line.map(([x, y]) => [g.w - x, 10 - y] as Pt)) });
const six: Glyph = { w: 6, s: [arc(5.6, 6.6, 5.6, 6.6, 256, 180), arc(3, 6.9, 3, 3.1, 0, 360)] };
const P: Glyph = { w: 5.8, s: [[[0, 10], [0, 0], [3.4, 0], ...arc(3.4, 2.75, 2.4, 2.75, 270, 450), [0, 5.5]]] };
const O: Glyph = { w: 6.8, s: [arc(3.4, 5, 3.4, 5, 0, 360)] };
const GLYPHS: Record<string, Glyph> = {
  '0': { w: 6, s: [arc(3, 5, 3, 5, 0, 360)] },
  '1': { w: 6, s: [[[1.4, 2.2], [3.6, 0], [3.6, 10]]] },
  '2': { w: 6, s: [[...arc(3, 3, 3, 3, 195, 375), [0, 10], [6, 10]]] },
  '3': { w: 6, s: [[...arc(3, 2.5, 2.7, 2.5, 200, 450), ...arc(3, 7.5, 3, 2.5, 270, 520)]] },
  '4': { w: 6, s: [[[4.6, 10], [4.6, 0], [0, 7], [6, 7]]] },
  '5': { w: 6, s: [[[5.6, 0], [1, 0], [0.55, 4.95], ...arc(3, 6.8, 3, 3.2, 215, 520)]] },
  '6': six,
  '7': { w: 6, s: [[[0, 0], [6, 0], [2.4, 10]]] },
  '8': { w: 6, s: [arc(3, 2.5, 2.6, 2.5, 0, 360), arc(3, 7.5, 3, 2.5, 0, 360)] },
  '9': flip(six),
  '$': { w: 6, s: [[...arc(3, 2.8, 2.7, 2.2, 335, 90), ...arc(3, 7.3, 3, 2.3, 270, 515)], [[3, -1], [3, 11]]] },
  ',': { w: 1.6, s: [[[0.8, 9.3], [0.8, 10], [0.1, 11.8]]] },
  '.': { w: 1.6, s: [[[0.8, 9.8], [0.8, 10]]] },
  '·': { w: 1.6, s: [[[0.8, 5.2], [0.8, 5.5]]] },
  ':': { w: 1.6, s: [[[0.8, 2.8], [0.8, 3.1]], [[0.8, 9.7], [0.8, 10]]] },
  '%': { w: 7, s: [arc(1.6, 2.2, 1.6, 2.2, 0, 360), arc(5.4, 7.8, 1.6, 2.2, 0, 360), [[6.2, 0], [0.8, 10]]] },
  '-': { w: 4.5, s: [[[0.4, 6], [4.1, 6]]] },
  '+': { w: 6, s: [[[0.4, 5.5], [5.6, 5.5]], [[3, 2.9], [3, 8.1]]] },
  '/': { w: 4.5, s: [[[4.5, -0.5], [0, 10.5]]] },
  '#': { w: 7, s: [[[2.6, 0], [1.4, 10]], [[5.6, 0], [4.4, 10]], [[0.5, 3.4], [7, 3.4]], [[0, 6.8], [6.5, 6.8]]] },
  ' ': { w: 3, s: [] },
  A: { w: 6, s: [[[0, 10], [3, 0], [6, 10]], [[1.1, 6.5], [4.9, 6.5]]] },
  B: { w: 6, s: [[[0, 5], [0, 0], [3.2, 0], ...arc(3.2, 2.5, 2.3, 2.5, 270, 450), [0, 5], [3.6, 5], ...arc(3.6, 7.5, 2.4, 2.5, 270, 450), [0, 10], [0, 5]]] },
  C: { w: 6.2, s: [arc(3.2, 5, 3.2, 5, 40, 320)] },
  D: { w: 6, s: [[[2.5, 0], [0, 0], [0, 10], ...arc(2.5, 5, 3.5, 5, 90, -90)]] },
  E: { w: 5.5, s: [[[5.5, 0], [0, 0], [0, 10], [5.5, 10]], [[0, 5], [4.6, 5]]] },
  F: { w: 5.5, s: [[[5.5, 0], [0, 0], [0, 10]], [[0, 5], [4.6, 5]]] },
  G: { w: 6.4, s: [arc(3.2, 5, 3.2, 5, -40, -320), [[3.8, 5.8], [6.4, 5.8], [6.4, 8.8]]] },
  H: { w: 6, s: [[[0, 0], [0, 10]], [[6, 0], [6, 10]], [[0, 5], [6, 5]]] },
  I: { w: 0.4, s: [[[0.2, 0], [0.2, 10]]] },
  J: { w: 5, s: [[[5, 0], [5, 7.4], ...arc(2.6, 7.4, 2.4, 2.6, 0, 180)]] },
  K: { w: 6, s: [[[0, 0], [0, 10]], [[5.6, 0], [0, 6.2]], [[2.1, 4.2], [6, 10]]] },
  L: { w: 5, s: [[[0, 0], [0, 10], [5, 10]]] },
  M: { w: 7, s: [[[0, 10], [0, 0], [3.5, 7], [7, 0], [7, 10]]] },
  N: { w: 6, s: [[[0, 10], [0, 0], [6, 10], [6, 0]]] },
  O,
  P,
  Q: { w: 6.8, s: [...O.s, [[4.2, 7.6], [6.8, 10.6]]] },
  R: { w: 5.8, s: [...P.s, [[3, 5.5], [5.8, 10]]] },
  S: { w: 6, s: [[...arc(3, 2.5, 2.7, 2.5, 335, 90), ...arc(3, 7.5, 3, 2.5, 270, 515)]] },
  T: { w: 6, s: [[[0, 0], [6, 0]], [[3, 0], [3, 10]]] },
  U: { w: 6, s: [[[0, 0], [0, 7], ...arc(3, 7, 3, 3, 180, 0), [6, 0]]] },
  V: { w: 6, s: [[[0, 0], [3, 10], [6, 0]]] },
  W: { w: 8, s: [[[0, 0], [2, 10], [4, 2], [6, 10], [8, 0]]] },
  X: { w: 6, s: [[[0, 0], [6, 10]], [[6, 0], [0, 10]]] },
  Y: { w: 6, s: [[[0, 0], [3, 5], [6, 0]], [[3, 5], [3, 10]]] },
  Z: { w: 6, s: [[[0, 0], [6, 0], [0, 10], [6, 10]]] },
};
const glyph = (char: string) => GLYPHS[char.toUpperCase()] ?? GLYPHS[' '];

export interface Bitmap4 { width: number; height: number; bytes: Uint8Array }

export function bitmap4(width = IMAGE.width, height = IMAGE.height): Bitmap4 {
  return { width, height, bytes: new Uint8Array(Math.ceil(width / 2) * height) };
}

export function shadeAt({ width, bytes }: Bitmap4, x: number, y: number) {
  return (bytes[y * Math.ceil(width / 2) + (x >> 1)] >> (x % 2 ? 0 : 4)) & 15;
}

function plot(map: Bitmap4, x: number, y: number, shade: number) {
  if (x < 0 || y < 0 || x >= map.width || y >= map.height || shade <= 0) return;
  const i = y * Math.ceil(map.width / 2) + (x >> 1), shift = x % 2 ? 0 : 4;
  const next = Math.min(15, Math.round(shade));
  if (next > ((map.bytes[i] >> shift) & 15)) map.bytes[i] = (map.bytes[i] & ~(15 << shift)) | (next << shift);
}

/** Anti-aliased polyline; `weight` is the stroke width in pixels. */
export function stroke(map: Bitmap4, points: readonly Pt[], weight: number, shade: number) {
  const half = weight / 2;
  for (let k = 0; k < points.length; k++) {
    const [ax, ay] = points[k], [bx, by] = points[Math.min(k + 1, points.length - 1)];
    const dx = bx - ax, dy = by - ay, length = dx * dx + dy * dy;
    for (let y = Math.floor(Math.min(ay, by) - half - 1); y <= Math.ceil(Math.max(ay, by) + half + 1); y++) {
      for (let x = Math.floor(Math.min(ax, bx) - half - 1); x <= Math.ceil(Math.max(ax, bx) + half + 1); x++) {
        const px = x + 0.5, py = y + 0.5;
        const t = length ? Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / length)) : 0;
        const d = Math.hypot(px - ax - t * dx, py - ay - t * dy);
        plot(map, x, y, shade * Math.max(0, Math.min(1, half + 0.5 - d)));
      }
    }
  }
}

const tracking = (cap: number) => cap >= 20 ? 1.5 : 2.6;

export function measure(text: string, cap: number) {
  const chars = Array.from(text);
  return chars.reduce((sum, char) => sum + (glyph(char).w + tracking(cap)) * cap / 10, 0) - (chars.length ? tracking(cap) * cap / 10 : 0);
}

/** Draws text with its baseline at `baseline`; returns the x after the last glyph. */
export function text(map: Bitmap4, value: string, x: number, baseline: number, cap: number, shade: number, align: 'left' | 'right' = 'left') {
  const scale = cap / 10, weight = Math.max(1.1, cap * 0.065);
  let pen = align === 'right' ? x - measure(value, cap) - weight / 2 - 0.5 : x + weight / 2;
  for (const char of value) {
    const g = glyph(char);
    for (const line of g.s) stroke(map, line.map(([gx, gy]) => [pen + gx * scale, baseline - (10 - gy) * scale] as Pt), weight, shade);
    pen += (g.w + tracking(cap)) * scale;
  }
  return pen - tracking(cap) * scale;
}

/** Large dollar figure with smaller cents, auto-fitted to `width`. */
function amount(map: Bitmap4, value: number, baseline: number, width: number) {
  const [whole, cents] = value.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }).split('.');
  const big = `$${whole}`, small = `.${cents}`;
  let cap = 40;
  while (cap > 18 && measure(big, cap) + 4 + measure(small, cap * 0.42) > width) cap -= 2;
  const end = text(map, big, 0, baseline, cap, 15);
  text(map, small, end + 4, baseline, Math.round(cap * 0.42), 10);
}

const LABEL = 9, LABEL_SHADE = 8, TOP = 11;

/** Thin 24h trace with a faint falling glow and a lit endpoint. */
export function sparkline(map: Bitmap4, closes: readonly number[], top: number, height: number) {
  if (closes.length < 2 || closes.some(n => !Number.isFinite(n) || n <= 0)) return;
  const width = map.width, low = Math.min(...closes), high = Math.max(...closes);
  const points: Pt[] = closes.map((close, i) => [
    1.5 + i * (width - 4) / (closes.length - 1),
    top + (high === low ? height / 2 : 2 + (high - close) / (high - low) * (height - 8)),
  ]);
  // 4x4 Bayer dithering turns the few dim levels into a smooth falling haze instead of bands.
  const glow = 22, bayer = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5];
  for (let x = 0; x < width; x++) {
    const seg = Math.min(points.length - 2, Math.max(0, Math.floor((x - 1.5) * (closes.length - 1) / (width - 4))));
    const [ax, ay] = points[seg], [bx, by] = points[seg + 1];
    const line = ay + (by - ay) * Math.max(0, Math.min(1, (x - ax) / (bx - ax)));
    for (let y = Math.ceil(line + 1); y < Math.min(map.height, line + glow); y++) {
      const level = 1.8 * (1 - (y - line) / glow) ** 2;
      plot(map, x, y, Math.floor(level + bayer[(y % 4) * 4 + (x % 4)] / 16));
    }
  }
  stroke(map, points, 1.4, 15);
  const [ex, ey] = points.at(-1)!;
  stroke(map, [[ex, ey], [ex, ey]], 5, 15);
}

const pct = (n: number) => `${n >= 0 ? '+' : '-'}${Math.abs(n).toFixed(2)}%`;

export function feedCard(coin: string, last: number | undefined, closes: readonly number[]) {
  const map = bitmap4();
  text(map, `${coin} / USDT`, 0, TOP, LABEL,LABEL_SHADE);
  const first = closes[0];
  if (last && first) text(map, `${pct((last / first - 1) * 100)}  24H`, map.width, TOP, LABEL,LABEL_SHADE + 2, 'right');
  if (last) amount(map, last, 62, map.width);
  sparkline(map, closes, 84, 56);
  return map.bytes;
}

/** Hairline scale with quarter ticks; the lit segment and needle mark notional against the cap. */
export function riskScale(map: Bitmap4, notional: number, cap: number, y: number) {
  const ratio = Number.isFinite(notional) && Number.isFinite(cap) && cap > 0 ? Math.min(1, Math.max(0, notional / cap)) : 0;
  const left = 1, right = map.width - 2, at = left + (right - left) * ratio;
  stroke(map, [[left, y], [right, y]], 1, 5);
  for (let q = 0; q <= 4; q++) {
    const x = left + (right - left) * q / 4;
    stroke(map, [[x, y - 4], [x, y + 4]], 1, 6);
  }
  if (ratio > 0) stroke(map, [[left, y], [at, y]], 2, 15);
  stroke(map, [[at, y - 9], [at, y + 9]], 1.4, 15);
  return ratio;
}

export function confirmCard(notional: number, cap: number) {
  const map = bitmap4();
  text(map, 'ESTIMATE', 0, TOP, LABEL,LABEL_SHADE);
  text(map, `CAP $${Math.round(cap)}`, map.width, TOP, LABEL,LABEL_SHADE, 'right');
  if (Number.isFinite(notional) && notional > 0) amount(map, notional, 62, map.width);
  const ratio = riskScale(map, notional, cap, 108);
  text(map, `${Math.round(ratio * 100)}% OF CAP`, 0, 140, LABEL, LABEL_SHADE + 2);
  text(map, 'SPOT 1X', map.width, 140, LABEL, LABEL_SHADE, 'right');
  return map.bytes;
}

export function equityCard(equity: number | null | undefined, slices: readonly { coin: string; usd: number }[], order?: string) {
  const map = bitmap4();
  text(map, 'SPOT EQUITY', 0, TOP, LABEL,LABEL_SHADE);
  if (equity == null || !(equity > 0)) return map.bytes;
  amount(map, equity, 62, map.width);
  const parts = slices.filter(s => s.usd > 0).sort((a, b) => b.usd - a.usd);
  const legend = parts.slice(0, 3).map(p => `${p.coin} ${Math.round(p.usd / equity * 100)}%`).join('   ');
  text(map, legend, 0, 92, LABEL, LABEL_SHADE + 2);
  if (order) text(map, order, 0, 116, LABEL, LABEL_SHADE);
  return map.bytes;
}

export function statusCard(label: string, status: string, detail: string) {
  const map = bitmap4();
  text(map, label, 0, TOP, LABEL,LABEL_SHADE);
  let cap = 40;
  while (cap > 18 && measure(status, cap) > map.width) cap -= 2;
  text(map, status, 0, 62, cap, 15);
  text(map, detail, 0, 92, LABEL, LABEL_SHADE + 2);
  return map.bytes;
}

/** Paints packed 4-bit pixels as waveguide-green alpha onto a 2D context. */
/** Browser emission colour for lit G2 pixels (#71F5A5). */
export const EMIT = [113, 245, 165] as const;
export function paintBytes(context: CanvasRenderingContext2D, bytes: Uint8Array, x: number, y: number,
  width = IMAGE.width, height = IMAGE.height, rgb: readonly [number, number, number] = EMIT) {
  const layer = document.createElement('canvas');
  Object.assign(layer, { width, height });
  const image = layer.getContext('2d')!.createImageData(width, height);
  const stride = Math.ceil(width / 2);
  for (let py = 0; py < height; py++) for (let px = 0; px < width; px++) {
    const shade = (bytes[py * stride + (px >> 1)] >> (px % 2 ? 0 : 4)) & 15;
    if (shade) image.data.set([...rgb, shade * 17], (py * width + px) * 4);
  }
  layer.getContext('2d')!.putImageData(image, 0, 0);
  context.drawImage(layer, x, y);
}
