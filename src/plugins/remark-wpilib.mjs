// Remark plugins that give MDX pages the features the Sphinx build had.
//
//  * remarkHeadingIds   – docutils-compatible heading anchors (+ explicit `{/* #id */}` ids)
//  * remarkAdmonitions  – `:::note` / `:::warning` / ... containers (all Sphinx admonition types)
//  * remarkCodeTabs     – <CodeTabs> wraps code blocks into synced language tabs (tab-set-code)
//  * remarkLinks        – links to other .mdx files, glossary terms (term:) and intersphinx (py:, std:)
//  * remarkLocalAssets  – `src="./images/x.png"` attributes on components become asset imports
//  * remarkAutoImport   – components used in MDX are imported automatically
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { parse as acornParse } from "acorn";
import { toString } from "mdast-util-to-string";
import { visit, SKIP } from "unist-util-visit";
import { makeId, uniqueId } from "./make-id.mjs";
import { contentDir, loadDocs } from "../lib/toctree.mjs";
import { intersphinx } from "../lib/site.mjs";

// ---------------------------------------------------------------------------
// helpers

const EXPLICIT_ID = /^\s*\/\*\s*#([A-Za-z0-9_:.-]+)\s*\*\/\s*$/;

function esm(code) {
  return {
    type: "mdxjsEsm",
    value: code,
    data: { estree: acornParse(code, { ecmaVersion: "latest", sourceType: "module" }) },
  };
}

function exprAttr(name, js) {
  return {
    type: "mdxJsxAttribute",
    name,
    value: {
      type: "mdxJsxAttributeValueExpression",
      value: js,
      data: { estree: acornParse(js, { ecmaVersion: "latest", sourceType: "module" }) },
    },
  };
}

function getAttr(node, name) {
  const a = node.attributes?.find((x) => x.type === "mdxJsxAttribute" && x.name === name);
  return a ? (typeof a.value === "string" || a.value == null ? (a.value ?? true) : a.value) : undefined;
}

function setAttr(node, name, value) {
  const a = node.attributes.find((x) => x.type === "mdxJsxAttribute" && x.name === name);
  if (a) a.value = value;
  else node.attributes.push({ type: "mdxJsxAttribute", name, value });
}

const isJsx = (n) => n.type === "mdxJsxFlowElement" || n.type === "mdxJsxTextElement";

function docnameOf(file) {
  const rel = path.relative(contentDir, file.path ?? file.history?.[0] ?? "");
  return rel.replace(/\\/g, "/").replace(/\.mdx?$/, "");
}

function warn(file, node, msg) {
  const where = `${path.relative(process.cwd(), file.path ?? "")}:${node?.position?.start?.line ?? "?"}`;
  const text = `[wpilib-docs] ${where}: ${msg}`;
  if (process.env.STRICT_LINKS === "1") throw new Error(text);
  console.warn(text);
}

// ---------------------------------------------------------------------------
// heading ids

export function remarkHeadingIds() {
  return (tree) => {
    const used = new Set();
    visit(tree, "heading", (node) => {
      let id;
      const last = node.children.at(-1);
      if (last?.type === "mdxTextExpression" && EXPLICIT_ID.test(last.value)) {
        id = last.value.match(EXPLICIT_ID)[1];
        node.children.pop();
        const prev = node.children.at(-1);
        if (prev?.type === "text") prev.value = prev.value.replace(/\s+$/, "");
        used.add(id);
      } else {
        id = uniqueId(makeId(toString(node)), used);
      }
      node.data ??= {};
      node.data.hProperties = { ...(node.data.hProperties ?? {}), id };
    });
  };
}

/** All anchors a page provides (headings, explicit ids, glossary terms). */
const anchorCache = new Map();
export function anchorsOf(file) {
  if (anchorCache.has(file)) return anchorCache.get(file);
  const src = fs.readFileSync(file, "utf8");
  const ids = new Set();
  const used = new Set();
  let inFence = false;
  for (const line of src.split("\n")) {
    if (/^\s*(```|~~~)/.test(line)) inFence = !inFence;
    if (inFence) continue;
    const h = line.match(/^#{1,6}\s+(.*)$/);
    if (h) {
      const ex = h[1].match(/\{\/\*\s*#([A-Za-z0-9_:.-]+)\s*\*\/\}\s*$/);
      if (ex) (ids.add(ex[1]), used.add(ex[1]));
      else {
        const text = h[1]
          .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
          .replace(/<[^>]+>/g, "")
          .replace(/\\(.)/g, "$1")
          .replace(/[*`$]/g, "");
        ids.add(uniqueId(makeId(text), used));
      }
    }
    for (const m of line.matchAll(/\bid="([^"]+)"/g)) ids.add(m[1]);
  }
  anchorCache.set(file, ids);
  return ids;
}

// ---------------------------------------------------------------------------
// admonitions

export const ADMONITIONS = {
  note: "note",
  seealso: "note",
  todo: "note",
  tip: "tip",
  hint: "tip",
  important: "tip",
  warning: "caution",
  caution: "caution",
  attention: "caution",
  danger: "danger",
  error: "danger",
};

export function remarkAdmonitions() {
  return (tree) => {
    visit(tree, "containerDirective", (node, index, parent) => {
      if (!(node.name in ADMONITIONS)) return;
      let title;
      const first = node.children[0];
      if (first?.type === "paragraph" && first.data?.directiveLabel) {
        node.children.shift();
        title = toString(first);
      }
      const attributes = [{ type: "mdxJsxAttribute", name: "type", value: node.name }];
      if (title) attributes.push({ type: "mdxJsxAttribute", name: "title", value: title });
      parent.children[index] = {
        type: "mdxJsxFlowElement",
        name: "Admonition",
        attributes,
        children: node.children,
        position: node.position,
      };
    });
  };
}

// ---------------------------------------------------------------------------
// code tabs: <CodeTabs> ```java ...``` <RemoteCode lang="c++"/> </CodeTabs>

const LANG_LABELS = {
  java: "Java",
  "c++": "C++",
  cpp: "C++",
  python: "Python",
  py: "Python",
  kotlin: "Kotlin",
  c: "C",
  js: "JavaScript",
  javascript: "JavaScript",
  json: "JSON",
  text: "Text",
};

export function remarkCodeTabs() {
  return (tree, file) => {
    visit(tree, (node) => {
      if (!(isJsx(node) && node.name === "CodeTabs")) return;
      const items = [];
      for (const child of node.children) {
        let lang;
        if (child.type === "code") lang = child.lang;
        else if (isJsx(child) && (child.name === "RemoteCode" || child.name === "Code")) lang = getAttr(child, "lang");
        else if (child.type === "mdxFlowExpression") continue;
        else {
          warn(file, child, "<CodeTabs> may only contain code blocks or <RemoteCode>");
          continue;
        }
        lang = String(lang ?? "text").toLowerCase();
        const label = (child.type === "code" && child.meta?.match(/label="([^"]+)"/)?.[1]) || LANG_LABELS[lang] || lang;
        items.push({
          type: "mdxJsxFlowElement",
          name: "TabItem",
          attributes: [
            { type: "mdxJsxAttribute", name: "label", value: label },
            {
              type: "mdxJsxAttribute",
              name: "sync",
              value: `tabcode-${lang === "cpp" ? "c++" : lang === "py" ? "python" : lang}`,
            },
          ],
          children: [child],
        });
      }
      const noSync = getAttr(node, "noSync");
      if (noSync) items.forEach((i) => (i.attributes = i.attributes.filter((a) => a.name !== "sync")));
      node.name = "Tabs";
      node.attributes = node.attributes.filter((a) => a.name === "syncGroup");
      node.children = items;
    });
  };
}

// ---------------------------------------------------------------------------
// links

let glossary = null;
function glossaryTerms() {
  if (glossary) return glossary;
  glossary = new Map();
  for (const [docname, doc] of loadDocs()) {
    const src = fs.readFileSync(doc.file, "utf8");
    if (!src.includes('<dl class="glossary">')) continue;
    for (const m of src.matchAll(/<dt id="term-([^"]+)">/g))
      glossary.set(m[1].toLowerCase(), { docname, id: `term-${m[1]}` });
  }
  return glossary;
}

const inventories = new Map();
async function inventory(name) {
  if (inventories.has(name)) return inventories.get(name);
  const base = intersphinx[name];
  const cacheFile = path.resolve(".cache/intersphinx", `${name}.inv`);
  let buf;
  try {
    const res = await fetch(new URL("objects.inv", base));
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    buf = Buffer.from(await res.arrayBuffer());
    fs.mkdirSync(path.dirname(cacheFile), { recursive: true });
    fs.writeFileSync(cacheFile, buf);
  } catch (e) {
    if (fs.existsSync(cacheFile)) buf = fs.readFileSync(cacheFile);
    else {
      console.warn(`[wpilib-docs] could not load intersphinx inventory ${name}: ${e}`);
      inventories.set(name, new Map());
      return inventories.get(name);
    }
  }
  // Sphinx inventory v2: 4 header lines, then zlib-compressed "name domain:role prio uri dispname"
  let off = 0;
  for (let i = 0; i < 4; i++) off = buf.indexOf(10, off) + 1;
  const body = zlib.inflateSync(buf.subarray(off)).toString("utf8");
  const map = new Map();
  for (const line of body.split("\n")) {
    const m = line.match(/^(.+?)\s+(\S+?):(\S+)\s+(-?\d+)\s+(\S*)\s+(.*)$/);
    if (!m) continue;
    const [, objname, domain, role, , uri] = m;
    const url = new URL(uri.endsWith("$") ? uri.slice(0, -1) + objname : uri, base).href;
    map.set(`${domain}:${role}:${objname}`, url);
    if (!map.has(`${domain}:*:${objname}`)) map.set(`${domain}:*:${objname}`, url);
  }
  inventories.set(name, map);
  return map;
}

async function resolveIntersphinx(target) {
  // py:class:wpilib.Encoder  |  std:label:ntcore_api
  const [domain, role, ...rest] = target.split(":");
  const name = rest.join(":").replace(/^~/, "");
  for (const inv of Object.keys(intersphinx)) {
    const map = await inventory(inv);
    const url =
      map.get(`${domain}:${role}:${name}`) ??
      map.get(`${domain}:*:${name}`) ??
      (role === "label" ? map.get(`std:label:${name.toLowerCase()}`) : undefined);
    if (url) return url;
  }
  return undefined;
}

const ASSET_RE = /\.(png|jpe?g|gif|svg|webp|avif|mp4|webm|pdf|zip|exe|ico|csv|txt|json|java|cpp|py)$/i;

/**
 * @param {{base: string}} opts  base: the site base URL (with trailing slash)
 */
export function remarkLinks({ base }) {
  return async (tree, file) => {
    const docs = loadDocs();
    const here = docnameOf(file);
    const dir = path.dirname(file.path);
    const pending = [];
    const imports = [];

    const resolveDoc = (url, node) => {
      const [p, hash] = url.split("#");
      const abs = p.startsWith("/") ? path.join(contentDir, p) : path.resolve(dir, p);
      const target = path
        .relative(contentDir, abs)
        .replace(/\\/g, "/")
        .replace(/\.mdx$/, "");
      if (!docs.has(target)) {
        warn(file, node, `link to unknown document ${url}`);
        return url;
      }
      if (hash && !anchorsOf(docs.get(target).file).has(hash)) warn(file, node, `link to unknown anchor ${url}`);
      return `${base}${target}.html${hash ? `#${hash}` : ""}`;
    };

    const rewrite = (url, node, setUrl, makeAssetLink) => {
      if (!url || /^(https?:|mailto:|#|data:)/.test(url)) {
        if (url?.startsWith("#") && url.length > 1 && !anchorsOf(file.path).has(url.slice(1)))
          warn(file, node, `link to unknown anchor ${url}`);
        return;
      }
      if (url.startsWith("term:")) {
        const key = url.slice(5).toLowerCase();
        const t = glossaryTerms().get(key);
        if (!t) return warn(file, node, `unknown glossary term ${url}`);
        setUrl(t.docname === here ? `#${t.id}` : `${base}${t.docname}.html#${t.id}`, { term: t.id });
        return;
      }
      if (/^(py|std):/.test(url)) {
        pending.push(
          resolveIntersphinx(url).then((u) => {
            if (!u) warn(file, node, `unresolved intersphinx reference ${url}`);
            setUrl(u ?? "#", { external: true });
          }),
        );
        return;
      }
      if (/\.mdx(#|$)/.test(url) || url.startsWith("/")) {
        setUrl(resolveDoc(url, node));
        return;
      }
      if (ASSET_RE.test(url.split("#")[0]) && makeAssetLink) {
        const abs = path.resolve(dir, decodeURI(url));
        if (!fs.existsSync(abs)) return warn(file, node, `link to missing file ${url}`);
        const name = `__asset${imports.length}`;
        imports.push(esm(`import ${name} from ${JSON.stringify(url + "?url")};`));
        makeAssetLink(name);
      }
    };

    visit(tree, (node, index, parent) => {
      if (node.type === "link") {
        rewrite(
          node.url,
          node,
          (u, extra) => {
            node.url = u;
            if (extra?.term) {
              node.data ??= {};
              node.data.hProperties = { className: ["term"], "data-term": extra.term };
            }
          },
          (name) => {
            parent.children[index] = {
              type: "mdxJsxTextElement",
              name: "a",
              attributes: [exprAttr("href", name), { type: "mdxJsxAttribute", name: "download", value: null }],
              children: node.children,
            };
          },
        );
      } else if (isJsx(node)) {
        // components that need to know which page they are on
        if (node.name === "TocTree" && getAttr(node, "doc") === undefined) setAttr(node, "doc", here);
        const href = getAttr(node, "href");
        if (typeof href === "string") rewrite(href, node, (u) => setAttr(node, "href", u), null);
      }
    });
    await Promise.all(pending);
    if (imports.length) tree.children.unshift(...imports);
  };
}

// ---------------------------------------------------------------------------
// src="./images/x.png" on components -> import

const ASSET_ATTRS = { Img: ["src"], Figure: ["src"], Video: ["src", "poster"] };

export function remarkLocalAssets() {
  return (tree, file) => {
    const imports = [];
    const dir = path.dirname(file.path);
    // SVGs (often drawio exports without intrinsic size) are not run through the image optimiser
    visit(tree, "image", (node, index, parent) => {
      if (!/\.svg$/i.test(node.url) || /^(https?:|data:|\/)/.test(node.url)) return;
      parent.children[index] = {
        type: "mdxJsxTextElement",
        name: "Img",
        attributes: [
          { type: "mdxJsxAttribute", name: "src", value: node.url },
          { type: "mdxJsxAttribute", name: "alt", value: node.alt ?? "" },
        ],
        children: [],
      };
    });
    visit(tree, (node) => {
      if (!isJsx(node) || !ASSET_ATTRS[node.name]) return;
      for (const attr of ASSET_ATTRS[node.name]) {
        const v = getAttr(node, attr);
        if (typeof v !== "string" || /^(https?:|data:|\/)/.test(v)) continue;
        if (!fs.existsSync(path.resolve(dir, decodeURI(v)))) {
          warn(file, node, `missing file ${v}`);
          continue;
        }
        const name = `__img${imports.length}`;
        const isImage = /\.(png|jpe?g|gif|webp|avif)$/i.test(v) && node.name !== "Video";
        imports.push(esm(`import ${name} from ${JSON.stringify(decodeURI(v) + (isImage ? "" : "?url"))};`));
        node.attributes = node.attributes.filter((a) => a.name !== attr);
        node.attributes.push(exprAttr(attr, name));
      }
    });
    if (imports.length) tree.children.unshift(...imports);
  };
}

// ---------------------------------------------------------------------------
// automatic component imports

export function remarkAutoImport({ components }) {
  return (tree) => {
    const used = new Set();
    visit(tree, (node) => {
      if (isJsx(node) && node.name && components[node.name]) used.add(node.name);
    });
    const imports = [...used].map((n) => esm(`import ${n} from ${JSON.stringify(components[n])};`));
    tree.children.unshift(...imports);
  };
}
