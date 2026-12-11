/** Minimal colour maths for theme derivation. Colours are CSS hex strings. */

export interface Rgba {
  r: number;
  g: number;
  b: number;
  a: number;
}

export function parseHex(hex: string): Rgba | null {
  const m = /^#([0-9a-f]{3,8})$/i.exec(hex.trim());
  if (!m) return null;
  let h = m[1];
  if (h.length === 3 || h.length === 4) h = [...h].map((c) => c + c).join("");
  if (h.length !== 6 && h.length !== 8) return null;
  const n = (i: number) => parseInt(h.slice(i, i + 2), 16);
  return { r: n(0), g: n(2), b: n(4), a: h.length === 8 ? n(6) / 255 : 1 };
}

const hx = (n: number) => Math.round(Math.max(0, Math.min(255, n))).toString(16).padStart(2, "0");

export function toHex({ r, g, b, a }: Rgba): string {
  return `#${hx(r)}${hx(g)}${hx(b)}${a < 1 ? hx(a * 255) : ""}`.toUpperCase();
}

/** Mixes `b` into `a` by `t` (0..1). Non-hex inputs return `a` unchanged. */
export function mix(a: string, b: string, t: number): string {
  const x = parseHex(a);
  const y = parseHex(b);
  if (!x || !y) return a;
  return toHex({
    r: x.r + (y.r - x.r) * t,
    g: x.g + (y.g - x.g) * t,
    b: x.b + (y.b - x.b) * t,
    a: x.a + (y.a - x.a) * t,
  });
}

export function withAlpha(c: string, alpha: number): string {
  const x = parseHex(c);
  return x ? toHex({ ...x, a: alpha }) : c;
}

/** Composites a translucent colour over an opaque background. */
export function flatten(c: string, over: string): string {
  const x = parseHex(c);
  const y = parseHex(over);
  if (!x || !y || x.a >= 1) return c;
  return toHex({ r: y.r + (x.r - y.r) * x.a, g: y.g + (x.g - y.g) * x.a, b: y.b + (x.b - y.b) * x.a, a: 1 });
}

function channel(v: number): number {
  const s = v / 255;
  return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
}

export function luminance(c: string): number {
  const x = parseHex(c);
  if (!x) return 0;
  return 0.2126 * channel(x.r) + 0.7152 * channel(x.g) + 0.0722 * channel(x.b);
}

/** WCAG contrast ratio between two opaque colours. */
export function contrast(a: string, b: string): number {
  const [l1, l2] = [luminance(a), luminance(b)].sort((p, q) => q - p);
  return (l1 + 0.05) / (l2 + 0.05);
}

/**
 * `c`, moved toward white or black (whichever contrasts more with `bg`) just far enough to reach
 * `min` against `bg`. Colours that already pass come back unchanged, so a theme that gets it
 * right is never altered.
 */
export function ensureContrast(c: string, bg: string, min: number): string {
  const solid = flatten(c, bg);
  if (contrast(solid, bg) >= min) return c;
  const toward = contrast("#FFFFFF", bg) >= contrast("#000000", bg) ? "#FFFFFF" : "#000000";
  for (let t = 0.04; t < 1; t += 0.04) {
    const m = mix(solid, toward, t);
    if (contrast(m, bg) >= min) return m;
  }
  return toward;
}
