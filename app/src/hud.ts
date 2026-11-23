import { glassesRow } from './glasses-text';
import { EMIT, IMAGE, paintBytes } from './gray4';

// One page model drives the G2 containers, the companion preview and the browser sandbox.
// Brightness ladder: 1 hints, 2 secondary, 4 the single focus. No borders, no rules.
export const ROW = 28;
export interface Slot { name: string; x: number; y: number; w: number; h: number; color: number; text: string; capture?: boolean }
export interface Page { key: string; slots: Slot[]; image?: { key: string; draw: () => Uint8Array } }

const M = 16, FULL = 576 - 2 * M, COLUMN = IMAGE.x - 2 * M;
const block = (name: string, y: number, rows: number, text: string, color: number, w = FULL, capture = false): Slot =>
  ({ name, x: M, y, w, h: rows * ROW + 4, color, text: glassesRow(text, rows, w), capture });
const head = (text: string) => block('head', 12, 1, text, 2);
const foot = (text: string) => block('foot', 252, 1, text, 1);

/** Text column on the left, one 4-bit card on the right. */
export function splitPage(view: string, title: string, main: string, meta: string, footer: string, image: Page['image']): Page {
  return { key: `${view}:split`, image, slots: [
    head(title), block('main', 52, 2, main, 4, COLUMN, true), block('meta', 116, 4, meta, 2, COLUMN), foot(footer)] };
}

export function textPage(view: string, title: string, main: string, meta: string, footer: string): Page {
  return { key: `${view}:text`, slots: [head(title), block('main', 52, 2, main, 4, FULL, true), block('meta', 116, 4, meta, 2), foot(footer)] };
}

/** Wheel list: the selected row is lit, neighbours stay at secondary brightness. */
export function listPage(view: string, title: string, rows: readonly string[], selected: number, footer: string): Page {
  const items = rows.slice(0, 5);
  return { key: `${view}:list:${items.length}`, slots: [head(title),
    ...items.map((row, i) => block(`row${i}`, 52 + i * 36, 1, row, i === selected ? 4 : 2, FULL, i === 0)), foot(footer)] };
}

/** Holdings column with two selectable actions beside an equity card. */
export function actionPage(view: string, title: string, body: string, actions: readonly [string, string], selected: number, footer: string, image: Page['image']): Page {
  return { key: `${view}:actions`, image, slots: [head(title), block('main', 52, 4, body, 2, COLUMN, true),
    ...actions.map((label, i) => block(`act${i}`, 180 + i * 34, 1, label, i === selected ? 4 : 1, COLUMN)), foot(footer)] };
}

const ALPHA = [0, 0.56, 0.74, 0.9, 1];
let drawn: { key: string; bytes: Uint8Array } | undefined;
export function imageBytes(image: NonNullable<Page['image']>) {
  if (drawn?.key !== image.key) drawn = { key: image.key, bytes: image.draw() };
  return drawn.bytes;
}

/** Browser rendering of a 576x288 logical page at Retina resolution with crisp pixels and optional transient bloom mirror. */
export function paintPage(canvas: HTMLCanvasElement, page: Page, bloom?: HTMLCanvasElement | null) {
  const context = canvas.getContext('2d');
  if (!context) return;
  const scale = canvas.width / 576;
  context.save();
  context.setTransform(1, 0, 0, 1, 0, 0);
  context.clearRect(0, 0, canvas.width, canvas.height);
  context.scale(scale, scale);
  context.imageSmoothingEnabled = false;
  if (page.image) paintBytes(context, imageBytes(page.image), IMAGE.x, IMAGE.y);
  context.font = '400 18px "IBM Plex Sans", -apple-system, "Helvetica Neue", Arial, sans-serif';
  context.textBaseline = 'alphabetic';
  for (const slot of page.slots) {
    context.fillStyle = `rgba(${EMIT.join(', ')}, ${ALPHA[slot.color]})`;
    slot.text.split('\n').forEach((line, i) => context.fillText(line, slot.x, slot.y + 20 + i * ROW, slot.w));
  }
  context.restore();
  const glow = bloom?.getContext('2d');
  if (glow) { glow.clearRect(0, 0, bloom!.width, bloom!.height); glow.drawImage(canvas, 0, 0); }
}
