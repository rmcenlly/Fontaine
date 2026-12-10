// Builds the Fontaine app icon masters from the generator in pen-f-round3.html.
//   node .impeccable/icon/build-icon.cjs
// Writes:
//   src-tauri/icons/source/fontaine.svg        the full drawing (48 px and up)
//   src-tauri/icons/source/fontaine-small.svg  a simplified, heavier drawing (16 to 32 px)
//   src/assets/mark.svg                       the same small drawing, for the title bar
//   src/assets/mark-full.svg                  the full drawing, for the empty editor
const fs = require("fs");
const path = require("path");

const here = __dirname;
const html = fs.readFileSync(path.join(here, "pen-f-round3.html"), "utf8");
const js = html.slice(html.indexOf("<script>") + 8, html.indexOf("</script>"));
const core = js.slice(0, js.indexOf("/* ---------- Page"));

const wrap = (svg) =>
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100" width="1024" height="1024"><g transform="translate(3 1) scale(0.94)">${svg}</g></svg>\n`;

// Full drawing: design U1 exactly as approved (start taper option C).
const full = (() => {
  globalThis.EDGE = 1.8;
  globalThis.START_TAPER = 0.45;
  const designs = eval(core + ";designs");
  return designs.find((d) => d.id === "u1").svg;
})();

// Small drawing: the same letter with heavier strokes and edging, a thicker pen, no hairline
// curl on the top right, and a trail that leaves the nib at full width so it doesn't vanish.
const small = (() => {
  globalThis.EDGE = 3.2;
  globalThis.START_TAPER = 0;
  return eval(core + `;(() => {
    const A = [61, 24], T = [33, 94], w = 9;
    return mark([
      [[[[37, 36], [25, 37], [20, 25], [31, 18]], [[31, 18], [43, 10], [60, 17], [75, 14.5]], [[75, 14.5], [86, 13], [93, 10], [95, 5]]], swell(2.4, 7, 2)],
      [[into([67.5, 14], [66, 17], A, T, 13)], (s) => { const x = Math.min(1, s / 0.7); return 4 + (w - 4) * x * x * (3 - 2 * x); }],
      [[[[35.2, 88.4], [34.5, 90.2], [33.7, 92.2], [33, 94]], [[33, 94], [30.8, 99.6], [19, 102.5], [10.5, 97]], [[10.5, 97], [4, 92.5], [5.5, 81], [14, 76.5]]], (s) => 2 + 3.4 * Math.pow(Math.sin(Math.PI * s), 0.6)],
      [[[[28, 61], [22, 59], [25, 52.5], [35, 53]], [[35, 53], [50, 54], [66, 51.5], [80, 47.8]]], swell(2.2, 4.6, 2)],
    ], A, T, w);
  })()`);
})();

const out = path.join(here, "..", "..", "src-tauri", "icons", "source");
fs.mkdirSync(out, { recursive: true });
fs.writeFileSync(path.join(out, "fontaine.svg"), wrap(full));
fs.writeFileSync(path.join(out, "fontaine-small.svg"), wrap(small));
fs.writeFileSync(path.join(__dirname, "..", "..", "src", "assets", "mark-full.svg"), wrap(full)); // empty-editor mark
fs.writeFileSync(path.join(__dirname, "..", "..", "src", "assets", "mark.svg"), wrap(small)); // title-bar mark
console.log("wrote", out);
