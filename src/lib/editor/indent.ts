/** Guesses indentation from the first few hundred indented lines (like VS Code's detectIndentation). */
export function detectIndent(text: string, fallback: { insertSpaces: boolean; size: number }): { insertSpaces: boolean; size: number } {
  let tabs = 0;
  let spaces = 0;
  const widths = new Map<number, number>();
  let prev = 0;
  let seen = 0;
  let start = 0;
  while (start < text.length && seen < 500) {
    let end = text.indexOf("\n", start);
    if (end < 0) end = text.length;
    const c = text.charCodeAt(start);
    if (c === 9) tabs++;
    else if (c === 32) {
      let n = 0;
      while (text.charCodeAt(start + n) === 32) n++;
      if (start + n < end && text.charCodeAt(start + n) !== 13) {
        spaces++;
        const delta = Math.abs(n - prev);
        if (delta >= 2 && delta <= 8) widths.set(delta, (widths.get(delta) ?? 0) + 1);
        prev = n;
      }
    } else if (start < end) prev = 0;
    if (c === 9 || c === 32) seen++;
    start = end + 1;
  }
  if (tabs === 0 && spaces === 0) return fallback;
  if (tabs > spaces) return { insertSpaces: false, size: fallback.size };
  let best = fallback.size;
  let bestCount = 0;
  for (const [w, n] of widths) if (n > bestCount || (n === bestCount && w < best)) [best, bestCount] = [w, n];
  return { insertSpaces: true, size: best };
}
