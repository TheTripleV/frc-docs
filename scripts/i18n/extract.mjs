#!/usr/bin/env node
// Extract translatable messages into gettext templates, one .pot per page, laid out like
// Sphinx's `gettext` builder output (gettext_compact = False) so the existing Transifex
// project, sphinx-intl and the wpilib-docs-translations scripts keep working:
//
//   node scripts/i18n/extract.mjs [outDir=locale/pot]
//   -> <outDir>/docs/software/foo.pot, <outDir>/index.pot, ...
import fs from "node:fs";
import path from "node:path";
import gettextParser from "gettext-parser";
import { segment } from "./segments.mjs";
import { project, version, copyright } from "../../src/lib/site.mjs";

const contentDir = path.resolve(path.dirname(new URL(import.meta.url).pathname), "../../src/content/docs");
const outDir = path.resolve(process.argv[2] ?? "locale/pot");

const walk = (d) =>
  fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(d, e.name);
    return e.isDirectory() ? walk(p) : e.name.endsWith(".mdx") ? [p] : [];
  });

export function messagesOf(file) {
  const src = fs.readFileSync(file, "utf8");
  const { segments, fmMessages, frontmatter } = segment(src);
  if (frontmatter?.draft) return null;
  const rel = path.relative(path.resolve(contentDir, "../../.."), file).replace(/\\/g, "/");
  const out = new Map();
  const add = (msgid, ref) => {
    if (!out.has(msgid)) out.set(msgid, []);
    out.get(msgid).push(ref);
  };
  for (const m of fmMessages) add(m.msgid, `${rel}:1`);
  for (const s of segments) add(s.msgid, `${rel}:${s.line}`);
  return out;
}

const now = new Date()
  .toISOString()
  .replace("T", " ")
  .replace(/:\d\d\.\d+Z$/, "+0000");
let files = 0;
let messages = 0;
for (const file of walk(contentDir)) {
  const msgs = messagesOf(file);
  if (!msgs || !msgs.size) continue;
  const docname = path
    .relative(contentDir, file)
    .replace(/\\/g, "/")
    .replace(/\.mdx$/, "");
  const headers = {
    "Project-Id-Version": `${project} ${version}`,
    "Report-Msgid-Bugs-To": "",
    "POT-Creation-Date": now,
    "PO-Revision-Date": "YEAR-MO-DA HO:MI+ZONE",
    "Last-Translator": "FULL NAME <EMAIL@ADDRESS>",
    "Language-Team": "LANGUAGE <LL@li.org>",
    "MIME-Version": "1.0",
    "Content-Type": "text/plain; charset=UTF-8",
    "Content-Transfer-Encoding": "8bit",
  };
  const translations = { "": {} };
  for (const [msgid, refs] of msgs) {
    translations[""][msgid] = { msgid, msgstr: [""], comments: { reference: refs.join("\n") } };
    messages++;
  }
  const pot = gettextParser.po.compile({ charset: "utf-8", headers, translations }, { foldLength: 76, sort: false });
  const header =
    `# SOME DESCRIPTIVE TITLE.\n# Copyright (C) ${copyright}\n` +
    `# This file is distributed under the same license as the ${project} package.\n` +
    `# FIRST AUTHOR <EMAIL@ADDRESS>, YEAR.\n#\n#, fuzzy\n`;
  const target = path.join(outDir, `${docname}.pot`);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, header + pot.toString("utf8").replace(/^#.*\n/gm, (l) => (l.startsWith("#:") ? l : "")));
  files++;
}
console.log(`[i18n] wrote ${messages} messages in ${files} templates to ${path.relative(process.cwd(), outDir)}`);
