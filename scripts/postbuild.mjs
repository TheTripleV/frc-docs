#!/usr/bin/env node
// Post-processing of the Astro output (dist/) so that the very same files work
//   * on Read the Docs under any /<lang>/<version>/ prefix,
//   * inside the downloadable htmlzip / WPILib installer, opened from file:// (offline),
// and to replace a few Sphinx extensions:
//
//  1. index pages are moved to Sphinx's URLs (docs/foo/index.html instead of docs/foo.html)
//  2. every site-internal URL is made relative (index.html is appended to directory links)
//  3. ES module scripts are bundled into one classic (deferred) script per page:
//     browsers refuse to load module scripts from file://
//  4. redirect pages are generated from src/redirects.txt (was sphinxext-rediraffe)
//  5. the offline-capable search index (search-index.js) is generated
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { build } from "esbuild";
import MiniSearch from "minisearch";
import { parse } from "node-html-parser";
import { canonicalBase, siteUrl } from "../src/lib/site.mjs";

const dist = path.resolve(process.argv[2] ?? "dist");
const base = canonicalBase; // e.g. /en/stable/
// 404.html is served for any missing URL, so it keeps absolute links into the current version
const notFoundBase = process.env.READTHEDOCS_VERSION
  ? base.replace(/\/stable\/$/, `/${process.env.READTHEDOCS_VERSION}/`)
  : base;
const contentDir = path.resolve("src/content/docs");
const log = (...a) => console.log("[postbuild]", ...a);

const walk = (dir, pred) =>
  fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name);
    return e.isDirectory() ? walk(p, pred) : pred(p) ? [p] : [];
  });

// ---------------------------------------------------------------------------
// 1. index pages
const indexDocs = walk(contentDir, (p) => p.endsWith(`${path.sep}index.mdx`))
  .map((p) =>
    path
      .relative(contentDir, p)
      .replace(/\\/g, "/")
      .replace(/\.mdx$/, ""),
  )
  .filter((d) => d !== "index");
const moved = new Map(); // "docs/foo.html" -> "docs/foo/index.html"
for (const doc of indexDocs) {
  const from = `${doc.slice(0, -"/index".length)}.html`;
  const to = `${doc}.html`;
  if (fs.existsSync(path.join(dist, from))) {
    fs.mkdirSync(path.dirname(path.join(dist, to)), { recursive: true });
    fs.renameSync(path.join(dist, from), path.join(dist, to));
    moved.set(from, to);
  }
}
log(`moved ${moved.size} index pages`);

// ---------------------------------------------------------------------------
// 2./3. rewrite URLs and scripts
const htmlFiles = walk(dist, (p) => p.endsWith(".html"));
const exists = (rel) => fs.existsSync(path.join(dist, rel));

/** Map a site path (relative to the base, no leading slash) to the file it ends up in. */
function sitePath(p) {
  let [pathname, rest = ""] = p.split(/(?=[?#])/);
  pathname = decodeURI(pathname);
  if (moved.has(pathname)) pathname = moved.get(pathname);
  if (pathname === "" || pathname.endsWith("/")) pathname += "index.html";
  else if (!path.extname(pathname)) {
    if (exists(`${pathname}.html`)) pathname += ".html";
    else if (exists(`${pathname}/index.html`)) pathname += "/index.html";
  }
  return encodeURI(pathname) + rest;
}

function relUrl(fromFile, url, absolute) {
  if (!url.startsWith(base)) return url;
  const target = sitePath(url.slice(base.length));
  if (absolute) return notFoundBase + target;
  const fromDir = path.posix.dirname(path.relative(dist, fromFile).replace(/\\/g, "/"));
  const [p, rest = ""] = target.split(/(?=[?#])/);
  let rel = path.posix.relative(fromDir, p) || path.posix.basename(p);
  return rel + rest;
}

const URL_ATTR = /(\s(?:href|src|poster|action|data-base|data-index|data-src))="([^"]*)"/g;
const SRCSET = /(\ssrcset)="([^"]*)"/g;
const ABS_SITE = new RegExp(`(${siteUrl.replace(/[.]/g, "\\.")}${base})([^"'<\\s]*)`, "g");

const bundles = new Map(); // key -> bundle file (dist relative)
let bundleCount = 0;
const tmpDir = path.join(dist, "_astro", ".tmp");

async function scriptsToClassic(html, file) {
  // collect module scripts in document order
  const re = /<script\b([^>]*)\btype="module"([^>]*)>([\s\S]*?)<\/script>/g;
  const parts = [];
  for (const m of html.matchAll(re)) {
    const attrs = m[1] + m[2];
    const src = attrs.match(/\ssrc="([^"]+)"/)?.[1];
    parts.push({ full: m[0], src, code: src ? null : m[3] });
  }
  if (!parts.length) return html;
  const entry = parts
    .map((p) => {
      if (p.src) {
        if (!p.src.startsWith(base)) throw new Error(`unexpected module script ${p.src} in ${file}`);
        return `import ${JSON.stringify(path.join(dist, p.src.slice(base.length)))};`;
      }
      const name = crypto.createHash("sha1").update(p.code).digest("hex").slice(0, 12);
      fs.mkdirSync(tmpDir, { recursive: true });
      const f = path.join(tmpDir, `inline-${name}.js`);
      // inline module code may use import specifiers relative to the site root
      fs.writeFileSync(
        f,
        p.code.replace(
          /(from\s*|import\s*\(?\s*)"(\/[^"]+)"/g,
          (_, a, s) => `${a}"${path.join(dist, s.slice(base.length))}"`,
        ),
      );
      return `import ${JSON.stringify(f)};`;
    })
    .join("\n");
  const key = crypto.createHash("sha1").update(entry).digest("hex").slice(0, 10);
  if (!bundles.has(key)) {
    const out = `_astro/page.${key}.js`;
    await build({
      stdin: { contents: entry, resolveDir: dist, sourcefile: `page-${key}.js` },
      bundle: true,
      format: "iife",
      minify: true,
      target: "es2020",
      outfile: path.join(dist, out),
      logLevel: "error",
      legalComments: "none",
    });
    bundles.set(key, out);
    bundleCount++;
  }
  // remove all module scripts, add one deferred classic script where the first one was
  let first = true;
  return html.replace(re, () => {
    if (!first) return "";
    first = false;
    return `<script defer src="${base}${bundles.get(key)}"></script>`;
  });
}

for (const file of htmlFiles) {
  let html = fs.readFileSync(file, "utf8");
  html = await scriptsToClassic(html, file);
  // modulepreload links are useless now
  html = html.replace(/<link rel="modulepreload"[^>]*>/g, "");
  const is404 = path.relative(dist, file) === "404.html";
  html = html.replace(URL_ATTR, (_, a, u) => `${a}="${relUrl(file, u, is404)}"`);
  html = html.replace(
    SRCSET,
    (_, a, v) => `${a}="${v.replace(/(\S+)(\s+[\d.]+[wx])?/g, (m, u, d = "") => relUrl(file, u, is404) + d)}"`,
  );
  // absolute canonical/og/hreflang URLs: fix the index page paths
  html = html.replace(ABS_SITE, (_, pre, p) => pre + sitePath(p));
  fs.writeFileSync(file, html);
}
fs.rmSync(tmpDir, { recursive: true, force: true });
log(`rewrote ${htmlFiles.length} html files, ${bundleCount} script bundles`);

// CSS: url(/en/stable/_astro/x.woff2) -> relative
for (const css of walk(dist, (p) => p.endsWith(".css"))) {
  const src = fs.readFileSync(css, "utf8");
  fs.writeFileSync(
    css,
    src.replace(/url\((["']?)(\/[^)"']+)\1\)/g, (_, q, u) => `url(${q}${relUrl(css, u)}${q})`),
  );
}

// sitemap: index pages
for (const xml of walk(dist, (p) => p.endsWith(".xml"))) {
  const src = fs.readFileSync(xml, "utf8");
  fs.writeFileSync(
    xml,
    src.replace(ABS_SITE, (_, pre, p) => pre + sitePath(p)),
  );
}

// ---------------------------------------------------------------------------
// 4. redirects (src/redirects.txt: "old/path.rst" "new/path.rst", append only)
const redirectsFile = path.resolve("src/redirects.txt");
let redirects = 0;
if (fs.existsSync(redirectsFile)) {
  const pairs = fs
    .readFileSync(redirectsFile, "utf8")
    .split("\n")
    .filter((l) => l.trim() && !l.trim().startsWith("#"))
    .map((l) => [...l.matchAll(/"([^"]+)"|(\S+)/g)].map((m) => m[1] ?? m[2]));
  const toHtml = (p) => p.replace(/\.(rst|mdx|md)$/, ".html");
  const map = new Map(pairs.map(([a, b]) => [toHtml(a), toHtml(b)]));
  const final = (p, seen = new Set()) => (map.has(p) && !seen.has(p) ? final(map.get(p), seen.add(p)) : p);
  for (const [from] of map) {
    const to = final(from);
    if (exists(from)) continue; // a real page lives here again
    if (!exists(to)) {
      console.warn(`[postbuild] redirect target does not exist: ${from} -> ${to}`);
      continue;
    }
    const rel = path.posix.relative(path.posix.dirname(from), to);
    fs.mkdirSync(path.dirname(path.join(dist, from)), { recursive: true });
    fs.writeFileSync(
      path.join(dist, from),
      `<!DOCTYPE html><html><head><meta charset="utf-8"><title>Redirecting…</title>` +
        `<link rel="canonical" href="${siteUrl}${base}${to}"><meta http-equiv="refresh" content="0; url=${rel}">` +
        `<script>location.replace(${JSON.stringify(rel)} + location.hash)</script></head>` +
        `<body><a href="${rel}">Redirecting to ${to}</a></body></html>`,
    );
    redirects++;
  }
}
log(`wrote ${redirects} redirect pages`);

// ---------------------------------------------------------------------------
// 5. search index
const sections = [];
for (const file of htmlFiles) {
  const rel = path.relative(dist, file).replace(/\\/g, "/");
  if (rel === "404.html" || rel === "print.html" || rel.startsWith("simulations/")) continue;
  const root = parse(fs.readFileSync(file, "utf8"));
  const main = root.querySelector(".sl-markdown-content");
  if (!main) continue;
  const page = root.querySelector("h1#_top")?.text.trim() ?? root.querySelector("title")?.text ?? rel;
  main.querySelectorAll("script, style, .expressive-code .copy, .wpilib-tabs__list, svg").forEach((n) => n.remove());
  let cur = { id: rel, title: page, page, url: rel, text: "" };
  const push = () => {
    const text = cur.text.replace(/\s+/g, " ").trim();
    if (text || cur.title === page) sections.push({ ...cur, text, excerpt: text.slice(0, 180) });
  };
  const visit = (node) => {
    for (const c of node.childNodes) {
      const tag = c.rawTagName?.toLowerCase();
      if (
        /^h[23]$/.test(tag ?? "") ||
        (c.classList?.contains("sl-heading-wrapper") && /^h[23]$/.test(c.firstChild?.rawTagName ?? ""))
      ) {
        const h = tag?.startsWith("h") ? c : c.querySelector("h2,h3");
        push();
        cur = { id: `${rel}#${h.id}`, title: h.text.trim(), page, url: `${rel}#${h.id}`, text: "" };
      } else if (c.nodeType === 3) cur.text += ` ${c.text}`;
      else if (c.childNodes?.length) visit(c);
    }
  };
  visit(main);
  push();
}
const ms = new MiniSearch({ fields: ["title", "page", "text"], storeFields: ["title", "page", "url", "excerpt"] });
const seenIds = new Set();
ms.addAll(sections.filter((s) => !seenIds.has(s.id) && seenIds.add(s.id)));
fs.writeFileSync(path.join(dist, "search-index.js"), `window.__WPILIB_SEARCH__=${JSON.stringify(ms)};`);
log(
  `search index: ${sections.length} sections, ${(fs.statSync(path.join(dist, "search-index.js")).size / 1e6).toFixed(1)} MB`,
);
