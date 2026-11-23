export const GRAPH = { x: 16, y: 208, width: 272, height: 28 };

function bitmap(width: number, height: number) {
  const stride = Math.ceil(width / 2);
  const bytes = new Uint8Array(stride * height);
  function pixel(x: number, y: number, shade: number) {
    const i = y * stride + (x >> 1);
    const shift = x % 2 === 0 ? 4 : 0;
    bytes[i] = (bytes[i] & ~(15 << shift)) | (shade << shift);
  }
  return { bytes, pixel };
}

export function sparkline(closes: readonly number[]) {
  const { width, height } = GRAPH;
  const { bytes, pixel } = bitmap(width, height);
  if (closes.length < 2 || closes.some(n => !Number.isFinite(n) || n <= 0)) return bytes;
  const low = Math.min(...closes), high = Math.max(...closes);
  const points = closes.map((close, i) => ({
    x: Math.round(i * (width - 1) / (closes.length - 1)),
    y: high === low ? Math.floor(height / 2) : Math.round(2 + (high - close) / (high - low) * (height - 6)),
  }));
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1], b = points[i];
    const steps = Math.max(1, b.x - a.x, Math.abs(b.y - a.y));
    for (let j = 0; j <= steps; j++) {
      const x = Math.round(a.x + (b.x - a.x) * j / steps);
      const y = Math.round(a.y + (b.y - a.y) * j / steps);
      for (let v = y + 2; v < height - 1; v++) pixel(x, v, 2);
      pixel(x, height - 1, 4);
      pixel(x, y + 1, 8);
      pixel(x, y, 15);
    }
  }
  return bytes;
}

export function capBar(notional: number, cap: number) {
  const { width, height } = GRAPH;
  const { bytes, pixel } = bitmap(width, height);
  const ratio = Number.isFinite(notional) && Number.isFinite(cap) && cap > 0 ? Math.min(1, Math.max(0, notional / cap)) : 0;
  const fill = Math.round(width * ratio);
  for (let x = 0; x < width; x++) {
    for (let y = 8; y < height - 8; y++) {
      pixel(x, y, x < fill ? (y === 8 ? 15 : 11) : 3);
    }
  }
  return bytes;
}

export function paintGraph(canvas: HTMLCanvasElement, bytes?: Uint8Array) {
  canvas.hidden = !bytes;
  if (!bytes) return;
  const { width, height } = GRAPH;
  const context = canvas.getContext('2d');
  if (!context) return;
  const image = context.createImageData(width, height);
  for (let i = 0; i < width * height; i++) {
    const shade = (bytes[i >> 1] >> (i % 2 ? 0 : 4)) & 15;
    if (!shade) continue;
    image.data.set([73, 255, 104, shade * 17], i * 4);
  }
  context.putImageData(image, 0, 0);
}
