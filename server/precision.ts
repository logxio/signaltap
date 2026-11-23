export function formatSize(size: number, szDecimals: number): string {
  if (!Number.isFinite(size) || size <= 0 || !Number.isInteger(szDecimals) || szDecimals < 0 || szDecimals > 6) throw new Error('Invalid order size or precision.');
  const factor = 10 ** szDecimals;
  const value = Math.floor(size * factor + 1e-9) / factor;
  if (value <= 0) throw new Error('Size is below the asset lot size.');
  return value.toFixed(szDecimals).replace(/\.?0+$/, match => match.startsWith('.') ? '' : match).replace(/(\.\d*?)0+$/, '$1');
}
export function formatPrice(price: number, szDecimals: number): string {
  if (!Number.isFinite(price) || price <= 0) throw new Error('Invalid price.');
  const decimals = Math.max(0, Math.min(6 - szDecimals, 4 - Math.floor(Math.log10(price))));
  const factor = 10 ** decimals;
  const rounded = Math.round(price * factor + 1e-9) / factor;
  if (rounded <= 0) throw new Error('Price is below the tick size.');
  return String(rounded);
}
export function splitSizeForCap(size: number, price: number, szDecimals: number, cap: number): string[] {
  if (!Number.isFinite(price) || price <= 0 || !Number.isFinite(cap) || cap <= 0) throw new Error('Invalid reduction price or cap.');
  const factor = 10 ** szDecimals;
  let remaining = Math.round(Number(formatSize(size, szDecimals)) * factor);
  const perOrder = Math.floor(cap / price * factor);
  if (perOrder < 1) throw new Error('Order cap is below one asset lot.');
  if (Math.ceil(remaining / perOrder) > 100) throw new Error('This reduction exceeds 100 orders. Choose a smaller close percentage.');
  const chunks: string[] = [];
  while (remaining > 0) { const lots = Math.min(remaining, perOrder); chunks.push(formatSize(lots / factor, szDecimals)); remaining -= lots; }
  return chunks;
}
