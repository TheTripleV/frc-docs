#!/usr/bin/env node
// Check external links of the built site (replaces `make linkcheck`).
//   npm run build && npm run linkcheck
import fs from "node:fs";
import path from "node:path";
import { parse } from "node-html-parser";

const dist = path.resolve(process.argv[2] ?? "dist");
const UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/148.0.0.0 Safari/537.36";
const TIMEOUT = 30_000;
const RETRIES = 3;
const WORKERS = 4;
// linkcheck_ignore
const ignore = [
  /wpilibpi\.local/,
  /andymark\.com/,
  /java\.com/,
  /playingwithfusion\.com\/contactus\.php/,
  /forums\.firstinspires\.org/,
  /digikey\.com/,
  /chiefdelphi\.com/,
  /raspberrypi\.com/,
  /stackoverflow\.com/,
  /allaboutcircuits\.com/,
  /knowledge\.ni\.com/,
  /reduxrobotics\.com/,
  /digilent\.com/,
  /digilentinc\.com/,
  /electrodragon\.com/,
  /filezilla-project\.org/,
  /miktex\.org/,
  /analog\.com/,
  /opencv\.org/,
  /strawberryperl\.com/,
  /docutils\.sourceforge\.io/,
  /cppreference\.com/,
  /thriftybot\.com/,
  /wcproducts\.com/,
  /store\.ctr-electronics\.com/,
  /calib\.io/,
  /limelightvision\.io/,
  /https:\/\/wiki\.debian\.org/,
  /^https:\/\/docs\.wpilib\.org\//,
  /youtube(-nocookie)?\.com\/embed/,
];
// linkcheck_anchors_ignore_for_url
const ignoreAnchors = [
  /github\.com/,
  /ni\.com\/en\/support\/downloads\/drivers\/download\.frc-game-tools\.html/,
  /developer\.apple\.com\/documentation\/technotes\/tn3179/,
];

const links = new Map(); // url -> Set(pages)
const walk = (d) =>
  fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(d, e.name);
    return e.isDirectory() ? walk(p) : e.name.endsWith(".html") ? [p] : [];
  });
for (const file of walk(dist)) {
  const html = fs.readFileSync(file, "utf8");
  if (html.includes('http-equiv="refresh"')) continue;
  const main = parse(html).querySelector(".sl-markdown-content");
  if (!main) continue;
  for (const a of main.querySelectorAll("a[href]")) {
    const href = a.getAttribute("href");
    if (!/^https?:\/\//.test(href) || ignore.some((r) => r.test(href))) continue;
    if (!links.has(href)) links.set(href, new Set());
    links.get(href).add(path.relative(dist, file));
  }
}

const pageCache = new Map();
async function get(url) {
  if (pageCache.has(url)) return pageCache.get(url);
  const p = (async () => {
    let last;
    for (let i = 0; i < RETRIES; i++) {
      try {
        const res = await fetch(url, {
          headers: { "User-Agent": UA },
          redirect: "follow",
          signal: AbortSignal.timeout(TIMEOUT),
        });
        const body = (res.headers.get("content-type") ?? "").includes("html") ? await res.text() : "";
        return { status: res.status, body };
      } catch (e) {
        last = e;
      }
    }
    return { status: 0, error: String(last?.cause?.code ?? last) };
  })();
  pageCache.set(url, p);
  return p;
}

const broken = [];
let timeouts = 0;
const queue = [...links.keys()];
await Promise.all(
  Array.from({ length: WORKERS }, async () => {
    while (queue.length) {
      const url = queue.shift();
      const [base, anchor] = url.split("#");
      const r = await get(base);
      if (r.status === 0) {
        if (/TIMEOUT|abort/i.test(r.error)) timeouts++;
        else broken.push(`${url}  (${r.error})`);
      } else if (r.status >= 400 && r.status !== 429) broken.push(`${url}  (HTTP ${r.status})`);
      else if (anchor && r.body && !ignoreAnchors.some((x) => x.test(url))) {
        const a = decodeURIComponent(anchor);
        if (!new RegExp(`(id|name)=["']?${a.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}["'\\s>]`).test(r.body))
          broken.push(`${url}  (anchor not found)`);
      }
    }
  }),
);
console.log(`checked ${links.size} external links (${timeouts} timeouts ignored)`);
if (broken.length) {
  for (const b of broken)
    console.log(`broken: ${b}\n    in ${[...links.get(b.split("  (")[0])].slice(0, 3).join(", ")}`);
  process.exit(1);
}
