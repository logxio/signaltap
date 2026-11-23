const ROW_WIDTH = 532;

// Conservative widths for the G2 firmware font, calibrated against evenhub-simulator 0.9.5 frames
// (about 8% wider than the rendered text so rows never overflow their container).
function glyphWidth(glyph: string) {
  if (glyph === ' ') return 7;
  if (/^[il.,:;'|!1I·]$/.test(glyph)) return 6;
  if (/^[MW@%]$/.test(glyph)) return 18;
  if (glyph.codePointAt(0)! > 0xff) return 26;
  return /^[A-Z$#&]$/.test(glyph) ? 13 : 11;
}
const measure = (text: string) => Array.from(text).reduce((n, g) => n + glyphWidth(g), 0);

/** Word wrap; a single word wider than the row is split by glyph. */
function wrap(text: string, width: number) {
  const rows: string[] = [];
  let row = '';
  for (const word of text.split(' ')) {
    const next = row ? `${row} ${word}` : word;
    if (measure(next) <= width) { row = next; continue; }
    if (row) rows.push(row);
    row = '';
    for (const glyph of word) {
      if (measure(row + glyph) > width) { rows.push(row); row = ''; }
      row += glyph;
    }
  }
  return [...rows, row];
}

/** Wraps each paragraph to `width` px and caps the block at `lines` rows, ending clipped text with an ellipsis. */
export function glassesRow(text: string, lines = 1, width = ROW_WIDTH) {
  const rows = text.split('\n').flatMap(paragraph => wrap(paragraph.trim(), width));
  if (rows.length <= lines) return rows.join('\n');
  const kept = rows.slice(0, lines);
  let tail = Array.from(kept[lines - 1]);
  while (tail.length && measure(tail.join('')) + glyphWidth('…') > width) tail = tail.slice(0, -1);
  kept[lines - 1] = `${tail.join('').trimEnd()}…`;
  return kept.join('\n');
}
