// Puts the site's pictures into the build output.
//  1. Every picture in the folders we own and curate (new series art) is always included, so a
//     picture can never be left out because of how its path is written in the code.
//  2. Older pictures in the top-level attached_assets folder are copied only if the code mentions them
//     (that folder is large and mostly screenshots).
import fs from "fs";
import path from "path";

const root = path.resolve(import.meta.dirname, "..");
const source = path.join(root, "attached_assets");
const out = path.join(root, "dist/public/assets");
const IMAGE = /\.(png|jpe?g|webp|svg|gif)$/i;

// Folders whose contents are all shown on the site.
const CURATED = ["quantum", "constellation", "hard-cologne"];
let copied = 0;
const copy = rel => {
  fs.mkdirSync(path.dirname(path.join(out, rel)), { recursive: true });
  fs.copyFileSync(path.join(source, rel), path.join(out, rel));
  copied++;
};
for (const folder of CURATED) {
  const dir = path.join(source, folder);
  if (!fs.existsSync(dir)) { console.warn("missing folder:", folder); continue; }
  for (const file of fs.readdirSync(dir)) if (IMAGE.test(file)) copy(`${folder}/${file}`);
}

// Pictures the code refers to by a plain "/assets/..." path.
const re = /\/assets\/([A-Za-z0-9_./~-]+\.(?:png|jpe?g|webp|svg))/g;
const found = new Set();
const walk = dir => {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p);
    else if (/\.(ts|tsx)$/.test(e.name) && !/\.test\./.test(e.name))
      for (const m of fs.readFileSync(p, "utf8").matchAll(re)) found.add(m[1]);
  }
};
["server", "shared", "client/src"].forEach(d => walk(path.join(root, d)));
let missing = 0;
for (const rel of found) {
  if (CURATED.some(folder => rel.startsWith(`${folder}/`)) && fs.existsSync(path.join(out, rel))) continue;
  if (!fs.existsSync(path.join(source, rel))) { console.warn("missing asset:", rel); missing++; continue; }
  copy(rel);
}
console.log(`copied ${copied} assets (${missing} missing)`);
// A picture the site refers to must exist, or the build stops instead of shipping a broken page.
if (missing > 0) process.exit(1);
