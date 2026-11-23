const ROW_WIDTH = 532;

function glyphWidth(glyph: string) {
  if (glyph === ' ') return 8;
  if (/^[MW@%]$/.test(glyph)) return 20;
  return glyph.codePointAt(0)! > 0xff ? 26 : 14;
}

export function glassesRow(text: string, lines = 1) {
  const rows: string[] = [];
  let row = '', width = 0;
  for (const glyph of text) {
    const next = width + glyphWidth(glyph);
    if (next > ROW_WIDTH) {
      if (rows.length === lines - 1) return [...rows, `${Array.from(row).slice(0, -2).join('').trimEnd()}…`].join('\n');
      rows.push(row.trimEnd());
      row = glyph.trimStart();
      width = row ? glyphWidth(glyph) : 0;
    } else {
      row += glyph;
      width = next;
    }
  }
  return [...rows, row.trimEnd()].join('\n');
}
