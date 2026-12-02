// Emits _static/glossary.js: term id -> definition HTML, for the hover tooltips on glossary links
// (was sphinx-hoverxref). A classic script so it also works offline.
import fs from "node:fs";
import { loadDocs } from "../../lib/toctree.mjs";
import { markdownToHtml } from "../../lib/markdown.mjs";

export async function GET() {
  const terms: Record<string, string> = {};
  for (const [, doc] of loadDocs()) {
    const src = fs.readFileSync(doc.file, "utf8");
    if (!src.includes('<dl class="glossary">')) continue;
    for (const m of src.matchAll(/<dt id="(term-[^"]+)">([\s\S]*?)<\/dt>\s*<dd>([\s\S]*?)<\/dd>/g)) {
      const md = m[3]
        .replace(/\]\((term:[^)]*|\.[^)]*\.mdx[^)]*)\)/g, "]()") // no links inside tooltips
        .replace(/<\/?[A-Za-z][^>]*>/g, "");
      terms[m[1]] = `<p><strong>${m[2].replace(/<[^>]+>/g, "")}</strong></p>` + (await markdownToHtml(md));
    }
  }
  return new Response(`window.__WPILIB_GLOSSARY__=${JSON.stringify(terms)};`, {
    headers: { "Content-Type": "text/javascript" },
  });
}
