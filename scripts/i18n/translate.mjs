// Apply gettext translations to MDX pages (the equivalent of Sphinx's i18n "Locale" transform).
//
//   translateTree(srcContentDir, outContentDir, poDir)
//
// poDir is <locale>/<lang>/LC_MESSAGES (one .po per page, as produced by Transifex/sphinx-intl).
// Untranslated or fuzzy messages, and translations that would break the MDX, stay in English.
import fs from "node:fs";
import path from "node:path";
import gettextParser from "gettext-parser";
import { stringify as stringifyYaml } from "yaml";
import { parser, segment } from "./segments.mjs";
import { makeId, uniqueId } from "../../src/plugins/make-id.mjs";
import { toString } from "mdast-util-to-string";

function loadCatalog(file) {
  if (!fs.existsSync(file)) return new Map();
  const po = gettextParser.po.parse(fs.readFileSync(file));
  const map = new Map();
  for (const ctx of Object.values(po.translations)) {
    for (const e of Object.values(ctx)) {
      if (!e.msgid || !e.msgstr?.[0]) continue;
      if ((e.comments?.flag ?? "").includes("fuzzy")) continue;
      map.set(e.msgid, e.msgstr[0]);
    }
  }
  return map;
}

/** Is `md` valid inline MDX that does not change the block structure? */
function validInline(md) {
  try {
    const tree = parser.parse(md);
    const kids = tree.children;
    return kids.length <= 1 && (!kids.length || kids[0].type === "paragraph");
  } catch {
    return false;
  }
}

function setPath(obj, p, value) {
  let o = obj;
  for (const k of p.slice(0, -1)) o = o[k];
  o[p.at(-1)] = value;
}

/** Translate one MDX source string. Returns {source, stats}. */
export function translateSource(source, catalog, warn = () => {}) {
  const stats = { total: 0, translated: 0, rejected: 0 };
  if (!catalog.size) return { source, stats };
  const { segments, frontmatter, fmRange, fmMessages, tree } = segment(source);
  const edits = [];
  // English heading anchors, computed exactly like remarkHeadingIds does
  const anchors = new Map();
  {
    const used = new Set();
    const walk = (n) => {
      if (n.type === "heading") {
        const last = n.children.at(-1);
        const m = last?.type === "mdxTextExpression" && last.value.match(/^\s*\/\*\s*#([A-Za-z0-9_:.-]+)\s*\*\/\s*$/);
        if (m) used.add(m[1]);
        else anchors.set(n, uniqueId(makeId(toString(n)), used));
      }
      n.children?.forEach(walk);
    };
    walk(tree);
  }
  for (const s of segments) {
    stats.total++;
    let tr = catalog.get(s.msgid);
    if (!tr) continue;
    tr = tr.replace(/\s*\n\s*/g, " ").trim();
    if (s.kind === "cell") tr = tr.replace(/(?<!\\)\|/g, "\\|");
    if (s.kind === "attr") {
      tr = tr.replace(/"/g, "&quot;");
    } else if (s.kind !== "alt" && !validInline(tr)) {
      stats.rejected++;
      warn(`invalid translation kept in English: ${JSON.stringify(tr.slice(0, 80))}`);
      continue;
    }
    if (s.kind === "heading") {
      // keep the English anchor so links from other pages keep working
      if (anchors.has(s.node)) tr += ` {/* #${anchors.get(s.node)} */}`;
    }
    edits.push([s.start, s.end, tr]);
    stats.translated++;
  }
  if (frontmatter && fmMessages.length) {
    let changed = false;
    for (const m of fmMessages) {
      stats.total++;
      const tr = catalog.get(m.msgid);
      if (!tr) continue;
      setPath(frontmatter, m.path, tr.replace(/\s*\n\s*/g, " ").trim());
      stats.translated++;
      changed = true;
    }
    if (changed) edits.push([fmRange[0], fmRange[1], `---\n${stringifyYaml(frontmatter, { lineWidth: 0 })}---`]);
  }
  edits.sort((a, b) => b[0] - a[0]);
  let out = source;
  for (const [s, e, t] of edits) out = out.slice(0, s) + t + out.slice(e);
  return { source: out, stats };
}

const walk = (d) =>
  fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(d, e.name);
    return e.isDirectory() ? walk(p) : [p];
  });

export function translateTree(srcDir, outDir, poDir) {
  const total = { total: 0, translated: 0, rejected: 0, pages: 0 };
  for (const file of walk(srcDir)) {
    const rel = path.relative(srcDir, file);
    const target = path.join(outDir, rel);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    if (!file.endsWith(".mdx")) {
      // assets: hard link when possible (fast, no extra disk), else copy
      try {
        fs.linkSync(file, target);
      } catch {
        fs.copyFileSync(file, target);
      }
      continue;
    }
    const docname = rel.replace(/\\/g, "/").replace(/\.mdx$/, "");
    const catalog = loadCatalog(path.join(poDir, `${docname}.po`));
    const { source, stats } = translateSource(fs.readFileSync(file, "utf8"), catalog, (m) =>
      console.warn(`[i18n] ${docname}: ${m}`),
    );
    fs.writeFileSync(target, source);
    total.total += stats.total;
    total.translated += stats.translated;
    total.rejected += stats.rejected;
    total.pages++;
  }
  return total;
}
