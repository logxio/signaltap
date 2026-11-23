type Decimal = string | number;
function parts(value: Decimal): [bigint, number] {
  const text = String(value);
  if (text.length > 100 || !/^\d+(?:\.\d+)?$/.test(text)) throw new Error('Invalid decimal.');
  const [whole, fraction = ''] = text.split('.');
  return [BigInt(whole + fraction), fraction.length];
}
function format(units: bigint, scale: number): string {
  if (!scale) return units.toString();
  const text = units.toString().padStart(scale + 1, '0');
  return `${text.slice(0, -scale)}.${text.slice(-scale)}`.replace(/0+$/, '').replace(/\.$/, '');
}
function align(a: Decimal, b: Decimal): [bigint, bigint, number] {
  const [x, sx] = parts(a), [y, sy] = parts(b);
  const scale = Math.max(sx, sy);
  return [x * 10n ** BigInt(scale - sx), y * 10n ** BigInt(scale - sy), scale];
}
export function compare(a: Decimal, b: Decimal) {
  const [x, y] = align(a, b);
  return x < y ? -1 : x > y ? 1 : 0;
}
export function add(a: Decimal, b: Decimal) {
  const [x, y, scale] = align(a, b);
  return format(x + y, scale);
}
export function multiply(a: Decimal, b: Decimal) {
  const [x, sx] = parts(a), [y, sy] = parts(b);
  return format(x * y, sx + sy);
}
export function divide(a: Decimal, b: Decimal, places = 12) {
  const [x, y] = align(a, b);
  return format(x * 10n ** BigInt(places) / y, places);
}
export function snap(value: Decimal, increment: Decimal, round: 'down' | 'up' = 'down') {
  const [x, step, scale] = align(value, increment);
  if (step === 0n) throw new Error('Invalid increment.');
  return format((round === 'up' ? (x + step - 1n) / step : x / step) * step, scale);
}
export function commonStep(a: Decimal, b: Decimal) {
  const [x, y, scale] = align(a, b);
  if (!y) return format(x, scale);
  let left = x, right = y;
  while (right) [left, right] = [right, left % right];
  return format(x / left * y, scale);
}
export function splitSizeForCap(qty: string, step: string, minQty: string, price: string, cap: number, minNotional: string): string[] {
  const lotValue = multiply(step, price);
  const perOrder = BigInt(divide(cap, lotValue, 0));
  if (perOrder === 0n) throw new Error('Order cap is below one lot.');
  const total = BigInt(divide(qty, step, 0));
  if (!total) return [];
  const count = (total + perOrder - 1n) / perOrder;
  if (count > 100n) throw new Error('This reduction exceeds 100 orders. Choose a smaller percentage.');
  const base = total / count, remainder = total % count;
  const smallest = multiply(base.toString(), step);
  if (compare(smallest, minQty) < 0 || compare(multiply(smallest, price), minNotional) < 0) return [];
  return Array.from({ length: Number(count) }, (_, i) => multiply((base + (BigInt(i) < remainder ? 1n : 0n)).toString(), step));
}
