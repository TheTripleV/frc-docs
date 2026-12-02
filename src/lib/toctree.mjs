// Builds the navigation tree from the `toctree:` frontmatter of every page,
// exactly like Sphinx builds its global toctree: the root `index.mdx` lists the
// top-level captions, every listed page may in turn declare its own toctrees.
//
// This module only uses Node APIs so it can be used from astro.config.mjs,
// components (at build time) and scripts alike.
import fs from "node:fs";
import path from "node:path";
import { parse as parseYaml } from "yaml";

export const contentDir = path.resolve(process.cwd(), "src/content/docs");

let cache = null;

/** Read the frontmatter of every page. Returns Map<docname, {title, toctree, file}>. */
export function loadDocs(dir = contentDir) {
  if (cache && cache.dir === dir) return cache.docs;
  const docs = new Map();
  const walk = (d) => {
    for (const ent of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, ent.name);
      if (ent.isDirectory()) walk(p);
      else if (ent.name.endsWith(".mdx") && !ent.name.startsWith("_")) {
        const src = fs.readFileSync(p, "utf8");
        const m = src.match(/^---\r?\n([\s\S]*?)\r?\n---/);
        const fm = m ? parseYaml(m[1]) || {} : {};
        const docname = path
          .relative(dir, p)
          .replace(/\\/g, "/")
          .replace(/\.mdx$/, "");
        docs.set(docname, {
          title: fm.title ?? docname,
          toctree: fm.toctree ?? [],
          file: p,
          frontmatter: fm,
          draft: !!fm.draft,
        });
      }
    }
  };
  walk(dir);
  cache = { dir, docs };
  return docs;
}

/** Resolve a toctree entry (relative docname like Sphinx, or absolute with a leading /). */
export function resolveDocname(fromDoc, ref) {
  ref = ref.replace(/\.mdx$/, "");
  if (ref.startsWith("/")) return path.posix.normalize(ref.slice(1));
  return path.posix.normalize(path.posix.join(path.posix.dirname(fromDoc), ref));
}

/** Normalised entries of one toctree: [{title, docname?, href?}] */
export function toctreeEntries(docs, fromDoc, toc) {
  return (toc.entries ?? []).map((e) => {
    if (typeof e === "string") {
      const docname = resolveDocname(fromDoc, e);
      if (!docs.has(docname)) throw new Error(`toctree in ${fromDoc} references unknown document ${e}`);
      return { docname, title: docs.get(docname).title };
    }
    if (e.href) return { title: e.title, href: e.href };
    const docname = resolveDocname(fromDoc, e.doc);
    if (!docs.has(docname)) throw new Error(`toctree in ${fromDoc} references unknown document ${e.doc}`);
    return { docname, title: e.title ?? docs.get(docname).title };
  });
}

/**
 * The global navigation: [{caption, items: Node[]}] where
 * Node = {title, docname?, href?, children: Node[]}.
 */
export function buildNav(docs = loadDocs()) {
  const seen = new Set(["index"]);
  const node = (entry, depth) => {
    const n = { title: entry.title, docname: entry.docname, href: entry.href, children: [] };
    if (!entry.docname || seen.has(entry.docname) || depth > 12) return n;
    seen.add(entry.docname);
    const doc = docs.get(entry.docname);
    for (const toc of doc.toctree) {
      if (toc.mimic) continue;
      for (const child of toctreeEntries(docs, entry.docname, toc)) n.children.push(node(child, depth + 1));
    }
    return n;
  };
  const root = docs.get("index");
  return root.toctree
    .filter((t) => !t.mimic)
    .map((t) => ({ caption: t.caption, items: toctreeEntries(docs, "index", t).map((e) => node(e, 1)) }));
}

/** Pages in reading order (used for previous/next links and the PDF). */
export function flatNav(nav = buildNav()) {
  const out = [];
  const visit = (n) => {
    if (n.docname) out.push(n);
    n.children.forEach(visit);
  };
  nav.forEach((g) => g.items.forEach(visit));
  return out;
}

/** Parent chain of a page (for breadcrumbs / opening sidebar sections). */
export function ancestors(nav, docname) {
  const chain = [];
  const visit = (n, stack) => {
    if (n.docname === docname) {
      chain.push(...stack);
      return true;
    }
    return n.children.some((c) => visit(c, [...stack, n]));
  };
  for (const g of nav) for (const n of g.items) if (visit(n, [])) return chain;
  return chain;
}

/** URL (relative to the site root, Sphinx-compatible) of a page. */
export function docUrl(docname) {
  return `${docname}.html`;
}

/** Section headings of a page: [{depth, text, id}] (used by inline toctrees). */
const headingCache = new Map();
export function docHeadings(file, makeId) {
  if (headingCache.has(file)) return headingCache.get(file);
  const out = [];
  let inFence = false;
  const used = new Set();
  for (const line of fs.readFileSync(file, "utf8").split("\n")) {
    if (/^\s*(```|~~~)/.test(line)) inFence = !inFence;
    if (inFence) continue;
    const h = line.match(/^(#{2,6})\s+(.*)$/);
    if (!h) continue;
    let raw = h[2];
    let id;
    const ex = raw.match(/\s*\{\/\*\s*#([A-Za-z0-9_:.-]+)\s*\*\/\}\s*$/);
    if (ex) {
      id = ex[1];
      raw = raw.slice(0, ex.index);
    }
    const text = raw
      .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
      .replace(/<[^>]+>/g, "")
      .replace(/\\(.)/g, "$1")
      .replace(/[*`]/g, "")
      .replace(/\$([^$]*)\$/g, "$1");
    if (id) used.add(id);
    else {
      id = makeId(text) || "section";
      for (let n = 1; used.has(id); n++) id = `${makeId(text) || "section"}-${n}`;
      used.add(id);
    }
    out.push({ depth: h[1].length, text, id });
  }
  headingCache.set(file, out);
  return out;
}
