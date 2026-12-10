// Dev aid: flags regex literals that look like they lost a backslash (e.g. /[\/]/ meant /[\\/]/).
// Usage: node scripts/dev/check-escapes.mjs
import fs from "node:fs";
import path from "node:path";

const walk = (d) =>
  fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)]));

let found = 0;
for (const f of walk("src").filter((f) => /\.(ts|svelte|js)$/.test(f))) {
  fs.readFileSync(f, "utf8")
    .split("\n")
    .forEach((line, i) => {
      // A character class holding only an escaped slash, or "\U" / "\[" after a drive letter.
      if (/\[\\\/\]/.test(line) || /:\\U/.test(line) || /\[\^\\\]/.test(line)) {
        console.log(`${f}:${i + 1}: ${line.trim()}`);
        found++;
      }
    });
}
const shortPath = (p) => p.replace(/^[A-Za-z]:[\\/]Users[\\/][^\\/]+/i, "~");
console.log("self-test:", shortPath("C:\\Users\\bob\\repos\\x"), "C:\\a\\b\\c".split(/[\\/]/).pop());
console.log(found ? `${found} suspect line(s)` : "no suspect lines");
