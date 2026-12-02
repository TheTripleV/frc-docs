#!/usr/bin/env node
// Fail if an image is larger than the limit (was scripts/imagesizechecker.py).
//   node scripts/imagesizecheck.mjs <dir> <max KB>
import fs from "node:fs";
import path from "node:path";
import { imageSizeExclusions } from "../src/lib/site.mjs";

const [dir = "src/content/docs", maxKb = "500"] = process.argv.slice(2);
const max = Number(maxKb) * 1000;
const exts = new Set([".png", ".jpg", ".jpeg", ".svg", ".webp", ".gif"]);
let bad = 0;
const walk = (d) => {
  for (const e of fs.readdirSync(d, { withFileTypes: true })) {
    const p = path.join(d, e.name);
    if (e.isDirectory()) walk(p);
    else if (exts.has(path.extname(e.name).toLowerCase())) {
      const rel = p.replace(/\\/g, "/");
      if (imageSizeExclusions.some((x) => rel.toLowerCase().endsWith(x.toLowerCase()))) continue;
      const size = fs.statSync(p).size;
      if (size > max) {
        console.log(`FILE SIZE IS TOO LARGE   File Size: ${size}  Path: ${rel}`);
        bad++;
      }
    }
  }
};
walk(dir);
if (bad) {
  console.log(`${bad} image(s) larger than ${maxKb} KB`);
  process.exit(1);
}
console.log(`All images are smaller than ${maxKb} KB`);
