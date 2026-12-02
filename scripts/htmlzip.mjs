#!/usr/bin/env node
// Zip the built site for offline use (the "htmlzip" download / WPILib installer docs).
//   node scripts/htmlzip.mjs [distDir=dist] [out=dist-zip/wpilib-docs.zip] [rootFolderName]
// The site only uses relative links and classic scripts, so it works straight from file://.
import fs from "node:fs";
import path from "node:path";
import { zipSync } from "fflate";

const [distArg = "dist", outArg = "dist-zip/wpilib-docs.zip", rootName] = process.argv.slice(2);
const dist = path.resolve(distArg);
const out = path.resolve(outArg);
const root = rootName ?? path.basename(out, ".zip");
const files = {};
const walk = (d) => {
  for (const e of fs.readdirSync(d, { withFileTypes: true })) {
    const p = path.join(d, e.name);
    if (e.isDirectory()) walk(p);
    else if (e.name !== "print.html") {
      const rel = path.relative(dist, p).replace(/\\/g, "/");
      const already = /\.(png|jpe?g|webp|gif|mp4|webm|zip|woff2?)$/i.test(e.name);
      files[`${root}/${rel}`] = [fs.readFileSync(p), { level: already ? 0 : 9 }];
    }
  }
};
walk(dist);
fs.mkdirSync(path.dirname(out), { recursive: true });
fs.writeFileSync(out, zipSync(files));
console.log(
  `[htmlzip] ${path.relative(process.cwd(), out)}: ${Object.keys(files).length} files, ${(fs.statSync(out).size / 1e6).toFixed(1)} MB`,
);
