// Splits an MDX page into translatable segments ("messages"), like Sphinx's gettext builder
// does for reStructuredText: paragraphs, headings, list items, table cells, admonition titles,
// glossary terms, image alt texts, the page title and toctree captions.
//
// A segment's msgid is the exact Markdown source of its inline content, so a translator sees
// (and keeps) the same markup: **bold**, `code`, [links](./page.mdx), <Gui>labels</Gui>, $math$...
import { unified } from "unified";
import remarkParse from "remark-parse";
import remarkMdx from "remark-mdx";
import remarkGfm from "remark-gfm";
import remarkMath from "remark-math";
import remarkDirective from "remark-directive";
import remarkFrontmatter from "remark-frontmatter";
import { parse as parseYaml } from "yaml";

export const parser = unified()
  .use(remarkParse)
  .use(remarkMdx)
  .use(remarkGfm)
  .use(remarkMath)
  .use(remarkDirective)
  .use(remarkFrontmatter, ["yaml"]);

const PHRASING = new Set([
  "text",
  "emphasis",
  "strong",
  "delete",
  "inlineCode",
  "inlineMath",
  "link",
  "linkReference",
  "image",
  "imageReference",
  "break",
  "footnoteReference",
  "mdxJsxTextElement",
  "mdxTextExpression",
  "html",
  "textDirective",
]);

const EXPLICIT_ID = /^\s*\/\*\s*#([A-Za-z0-9_:.-]+)\s*\*\/\s*$/;

/** Normalise a msgid: continuation lines (with their indentation) are joined with a single space. */
export function normalize(s) {
  return s.replace(/[ \t]*\r?\n[ \t>]*/g, " ").trim();
}

function hasText(s) {
  return /\p{L}/u.test(s.replace(/\]\([^)]*\)/g, "]"));
}

/**
 * @returns {{segments: Array<{kind, start, end, msgid, line, node?}>, frontmatter: object|null, fmRange: [number, number]|null, tree}}
 * start/end are offsets into `source` of the text a translation replaces.
 */
export function segment(source) {
  const tree = parser.parse(source);
  const segments = [];
  let frontmatter = null;
  let fmRange = null;

  const add = (kind, start, end, node) => {
    const raw = source.slice(start, end);
    const msgid = normalize(raw);
    if (!msgid || !hasText(msgid)) return;
    segments.push({ kind, start, end, msgid, line: node.position.start.line, node });
  };

  const inline = (kind, node, children = node.children) => {
    let kids = children;
    if (kind === "heading") {
      const last = kids.at(-1);
      if (last?.type === "mdxTextExpression" && EXPLICIT_ID.test(last.value)) kids = kids.slice(0, -1);
    }
    if (!kids.length) return;
    add(kind, kids[0].position.start.offset, kids.at(-1).position.end.offset, node);
  };

  const visit = (node, parent) => {
    switch (node.type) {
      case "yaml":
        frontmatter = parseYaml(node.value) ?? {};
        fmRange = [node.position.start.offset, node.position.end.offset];
        return;
      case "code":
      case "math":
      case "mdxjsEsm":
      case "mdxFlowExpression":
        return;
      case "paragraph":
        // a paragraph that is only an image: its alt text is the message (like Sphinx)
        const isImg = (c) => c.type === "image" || (c.type === "mdxJsxTextElement" && /^(Img|img)$/.test(c.name));
        if (node.children.every((c) => isImg(c) || (c.type === "text" && !c.value.trim()))) break;
        // <dt>term</dt>, <summary>…</summary>, <ButtonLink>…</ButtonLink> alone on a line: translate the content
        const only = node.children.filter((c) => !(c.type === "text" && !c.value.trim()));
        if (only.length === 1 && only[0].type === "mdxJsxTextElement" && only[0].children.length) {
          inline("element", only[0]);
          break;
        }
        inline(node.data?.directiveLabel ? "label" : "paragraph", node);
        break;
      case "heading":
        inline("heading", node);
        break;
      case "tableCell":
        inline("cell", node);
        break;
      case "mdxJsxFlowElement":
        if (node.children.length && node.children.every((c) => PHRASING.has(c.type))) {
          inline("element", node);
          break;
        }
        break;
    }
    // alt texts (Markdown images and alt="" on components)
    if (node.type === "image" && node.alt) {
      const raw = source.slice(node.position.start.offset, node.position.end.offset);
      const i = raw.indexOf("[") + 1;
      const j = raw.indexOf("](");
      if (i > 0 && j > i) add("alt", node.position.start.offset + i, node.position.start.offset + j, node);
    }
    if ((node.type === "mdxJsxFlowElement" || node.type === "mdxJsxTextElement") && node.attributes) {
      for (const a of node.attributes) {
        if (a.type !== "mdxJsxAttribute" || a.name !== "alt" || typeof a.value !== "string" || !a.value) continue;
        const raw = source.slice(node.position.start.offset, node.position.end.offset);
        const m = raw.match(/\balt=(["'])/);
        if (!m) continue;
        const s = node.position.start.offset + m.index + m[0].length;
        const e = source.indexOf(m[1], s);
        add("attr", s, e, node);
      }
    }
    if (node.children) for (const c of node.children) visit(c, node);
  };
  visit(tree, null);
  // drop segments nested in another one (e.g. an alt text inside a translated paragraph)
  segments.sort((a, b) => a.start - b.start || b.end - a.end);
  for (let i = segments.length - 1; i > 0; i--) {
    const outer = segments.slice(0, i).find((o) => o.start <= segments[i].start && o.end >= segments[i].end);
    if (outer) segments.splice(i, 1);
  }

  // frontmatter messages (title, toctree captions and entry titles)
  const fmMessages = [];
  if (frontmatter) {
    if (frontmatter.title) fmMessages.push({ path: ["title"], msgid: String(frontmatter.title) });
    (frontmatter.toctree ?? []).forEach((t, i) => {
      if (t.caption) fmMessages.push({ path: ["toctree", i, "caption"], msgid: t.caption });
      (t.entries ?? []).forEach((e, j) => {
        if (e && typeof e === "object" && e.title)
          fmMessages.push({ path: ["toctree", i, "entries", j, "title"], msgid: e.title });
      });
    });
  }
  return { segments, frontmatter, fmRange, fmMessages, tree };
}
