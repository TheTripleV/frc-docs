#!/usr/bin/env node
// Build the PDF version of the documentation (replaces `make latexpdf`).
//   npm run pdf [-- out.pdf]
// Builds the site with the print page (BUILD_PRINT=1) unless dist/print.html exists already,
// then prints it with Chromium (Playwright).
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import http from "node:http";
import { chromium } from "playwright";
import { project, version } from "../src/lib/site.mjs";

const out = path.resolve(process.argv[2] ?? "dist-pdf/wpilib.pdf");
const dist = path.resolve(process.env.PDF_DIST ?? "dist");
if (!fs.existsSync(path.join(dist, "print.html"))) {
  execFileSync(process.execPath, ["node_modules/astro/bin/astro.mjs", "build"], {
    stdio: "inherit",
    env: { ...process.env, BUILD_PRINT: "1" },
  });
  execFileSync(process.execPath, ["scripts/postbuild.mjs"], { stdio: "inherit" });
}

// serve dist/ over HTTP (images loaded from file:// cannot be re-encoded through a canvas)
const types = {
  ".html": "text/html",
  ".js": "text/javascript",
  ".css": "text/css",
  ".svg": "image/svg+xml",
  ".woff2": "font/woff2",
};
const server = http
  .createServer((req, res) => {
    const file = path.join(dist, decodeURIComponent(new URL(req.url, "http://x").pathname));
    if (!file.startsWith(dist) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
      res.writeHead(404).end();
      return;
    }
    res.writeHead(200, { "Content-Type": types[path.extname(file)] ?? "application/octet-stream" });
    fs.createReadStream(file).pipe(res);
  })
  .listen(0);
const port = server.address().port;

const browser = await chromium.launch();
const page = await browser.newPage();
page.setDefaultTimeout(10 * 60 * 1000);
await page.goto(`http://localhost:${port}/print.html`, { waitUntil: "load" });
await page.evaluate(async () => {
  // load every image now, point links to other pages at their chapter in this document
  document.querySelectorAll("img[loading=lazy]").forEach((i) => (i.loading = "eager"));
  const docs = new Set([...document.querySelectorAll("[data-docname]")].map((a) => a.dataset.docname));
  for (const a of document.querySelectorAll(".print-page a[href]")) {
    const u = new URL(a.getAttribute("href"), location.href);
    if (u.origin !== location.origin) continue;
    const rel = decodeURI(u.pathname)
      .slice(1)
      .replace(/\.html$/, "");
    if (rel && docs.has(rel)) a.setAttribute("href", `#doc-${rel}`);
  }
  // all tabs visible (each labelled)
  document.querySelectorAll(".wpilib-tab-panel").forEach((p) => (p.hidden = false));
  await Promise.all(
    [...document.images].filter((i) => !i.complete).map((i) => new Promise((r) => (i.onload = i.onerror = r))),
  );
  // Chromium embeds JPEG data as-is but stores every other raster format uncompressed-ish:
  // re-encode raster images as (downscaled) JPEG on a white background to keep the PDF small.
  for (const img of document.images) {
    if (!img.naturalWidth || /\.svg($|\?)/.test(img.currentSrc)) continue;
    const scale = Math.min(1, 1400 / img.naturalWidth);
    const c = document.createElement("canvas");
    c.width = Math.round(img.naturalWidth * scale);
    c.height = Math.round(img.naturalHeight * scale);
    const ctx = c.getContext("2d");
    ctx.fillStyle = "#fff";
    ctx.fillRect(0, 0, c.width, c.height);
    try {
      ctx.drawImage(img, 0, 0, c.width, c.height);
      const w = img.getBoundingClientRect().width || img.width;
      img.removeAttribute("srcset");
      img.src = c.toDataURL("image/jpeg", 0.82);
      if (w) img.style.width = `${w}px`;
    } catch {
      /* cross-origin image: keep as is */
    }
  }
  await Promise.all(
    [...document.images].filter((i) => !i.complete).map((i) => new Promise((r) => (i.onload = i.onerror = r))),
  );
});
await page.emulateMedia({ media: "print" });
fs.mkdirSync(path.dirname(out), { recursive: true });
await page.pdf({
  path: out,
  format: "Letter",
  printBackground: true,
  outline: true,
  tagged: true,
  margin: { top: "0.75in", bottom: "0.75in", left: "0.6in", right: "0.6in" },
  displayHeaderFooter: true,
  headerTemplate: `<div style="font-size:8px;width:100%;text-align:center;color:#666">${project} ${version}</div>`,
  footerTemplate: `<div style="font-size:8px;width:100%;text-align:center;color:#666"><span class="pageNumber"></span> / <span class="totalPages"></span></div>`,
});
await browser.close();
server.close();
console.log(`[pdf] ${path.relative(process.cwd(), out)} (${(fs.statSync(out).size / 1e6).toFixed(1)} MB)`);
