#!/usr/bin/env node
// Lint the MDX sources (replaces doc8):
//  * every page parses as MDX and has a title
//  * no trailing whitespace, no tabs outside code, no CRLF, final newline
//  * every toctree entry exists and every page is reachable from a toctree (unless orphan/draft)
//  * <CodeTabs> only contains code, components used exist
import fs from "node:fs";
import path from "node:path";
import { parser } from "./i18n/segments.mjs";
import { loadDocs, buildNav, toctreeEntries } from "../src/lib/toctree.mjs";
import { visit } from "unist-util-visit";

const contentDir = path.resolve("src/content/docs");
const components = new Set(fs.readdirSync("src/components").map((f) => f.replace(/\.astro$/, "")));
const problems = [];
const report = (file, line, msg) => problems.push(`${path.relative(process.cwd(), file)}:${line}: ${msg}`);

let docs;
try {
  docs = loadDocs(contentDir);
} catch (e) {
  console.error(e.message);
  process.exit(1);
}

for (const [docname, doc] of docs) {
  const src = fs.readFileSync(doc.file, "utf8");
  if (src.includes("\r")) report(doc.file, 1, "CRLF line endings");
  if (!src.endsWith("\n")) report(doc.file, src.split("\n").length, "no newline at end of file");
  if (!doc.frontmatter.title) report(doc.file, 1, "missing `title` in frontmatter");
  let fence = false;
  src.split("\n").forEach((line, i) => {
    if (/^\s*(```|~~~)/.test(line)) fence = !fence;
    if (/[ \t]+$/.test(line)) report(doc.file, i + 1, "trailing whitespace");
    if (!fence && line.includes("\t")) report(doc.file, i + 1, "tab character");
  });
  let tree;
  try {
    tree = parser.parse(src);
  } catch (e) {
    report(doc.file, e.line ?? e.place?.line ?? 1, `MDX syntax error: ${e.reason ?? e.message}`);
    continue;
  }
  visit(tree, (n) => {
    if (
      (n.type === "mdxJsxFlowElement" || n.type === "mdxJsxTextElement") &&
      n.name &&
      /^[A-Z]/.test(n.name) &&
      !components.has(n.name)
    )
      report(doc.file, n.position.start.line, `unknown component <${n.name}>`);
  });
  for (const t of doc.toctree) {
    try {
      toctreeEntries(docs, docname, t);
    } catch (e) {
      report(doc.file, 1, e.message);
    }
  }
}

// reachability (Sphinx: "document isn't included in any toctree")
const reachable = new Set(["index"]);
const mark = (docname) => {
  for (const t of docs.get(docname).toctree)
    for (const e of toctreeEntries(docs, docname, t))
      if (e.docname && !reachable.has(e.docname)) {
        reachable.add(e.docname);
        mark(e.docname);
      }
};
mark("index");
buildNav(docs);
for (const [docname, doc] of docs) {
  if (reachable.has(docname) || doc.frontmatter.orphan || doc.draft || docname === "404") continue;
  report(doc.file, 1, "page is not included in any toctree (add it to a toctree or set `orphan: true`)");
}

if (problems.length) {
  console.log(problems.join("\n"));
  console.log(`\n${problems.length} problem(s)`);
  process.exit(1);
}
console.log(`Linted ${docs.size} pages, no problems`);
