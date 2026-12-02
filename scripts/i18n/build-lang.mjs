#!/usr/bin/env node
// Build the site in another language from gettext catalogs (the equivalent of
// `sphinx-build -D language=es`).
//
//   node scripts/i18n/build-lang.mjs <lang> [--locale <dir>] [--out <dir>]
//
//   <lang>      es, fr, he, pt, tr, zh_CN ... (also accepts Read the Docs codes like zh-cn)
//   --locale    directory containing <lang>/LC_MESSAGES/**/*.po (default: ./locale, or
//               ../locale when built from the wpilib-docs-translations repository)
//   --out       where to put the built site (default: dist-<lang>)
//
// Starlight always reads pages from src/content/docs, so the project is mirrored into
// .build/<lang>/ (sources copied, node_modules linked) and the pages are translated there.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { translateTree } from "./translate.mjs";
import { languages } from "../../src/lib/site.mjs";

const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), "../..");
const args = process.argv.slice(2);
const opt = (name, def) => {
  const i = args.indexOf(name);
  return i >= 0 ? args.splice(i, 2)[1] : def;
};
const localeArg = opt("--locale");
const outArg = opt("--out");
const requested = args[0];
if (!requested) {
  console.error("usage: build-lang.mjs <lang> [--locale dir] [--out dir]");
  process.exit(2);
}
const lang =
  Object.keys(languages).find((l) => l.toLowerCase().replace("_", "-") === requested.toLowerCase().replace("_", "-")) ??
  requested;

const localeDir = path.resolve(
  localeArg ?? [path.join(root, "locale"), path.join(root, "..", "locale")].find((d) => fs.existsSync(d)) ?? "locale",
);
// Transifex language codes used by the translations repository (lang_map: es_MX: es, ...)
const poDir = path.join(localeDir, lang, "LC_MESSAGES");
if (lang !== "en" && !fs.existsSync(poDir)) console.warn(`[i18n] no catalogs in ${poDir}; building untranslated`);

const work = path.join(root, ".build", lang);
fs.rmSync(work, { recursive: true, force: true });
fs.mkdirSync(work, { recursive: true });
const SKIP = new Set(["node_modules", "dist", ".build", ".git", ".astro", "_mdx_out", "source", "locale"]);
for (const ent of fs.readdirSync(root, { withFileTypes: true })) {
  if (SKIP.has(ent.name) || ent.name.startsWith("dist-")) continue;
  const from = path.join(root, ent.name);
  const to = path.join(work, ent.name);
  if (ent.name === "src") {
    fs.cpSync(from, to, { recursive: true, filter: (p) => !p.startsWith(path.join(from, "content", "docs")) });
  } else if (ent.name === ".cache") {
    fs.symlinkSync(from, to);
  } else {
    fs.cpSync(from, to, { recursive: true });
  }
}
fs.symlinkSync(path.join(root, "node_modules"), path.join(work, "node_modules"));

const stats = translateTree(path.join(root, "src/content/docs"), path.join(work, "src/content/docs"), poDir);
console.log(
  `[i18n] ${lang}: ${stats.translated}/${stats.total} messages translated in ${stats.pages} pages` +
    (stats.rejected ? `, ${stats.rejected} invalid translations ignored` : ""),
);

const env = { ...process.env, DOCS_LANGUAGE: lang, DOCS_NO_GIT: "1" };
execFileSync(process.execPath, [path.join(root, "node_modules/astro/bin/astro.mjs"), "build"], {
  cwd: work,
  env,
  stdio: "inherit",
});
execFileSync(process.execPath, [path.join(work, "scripts/postbuild.mjs")], { cwd: work, env, stdio: "inherit" });

const out = path.resolve(outArg ?? path.join(root, `dist-${lang}`));
fs.rmSync(out, { recursive: true, force: true });
fs.mkdirSync(path.dirname(out), { recursive: true });
try {
  fs.renameSync(path.join(work, "dist"), out);
} catch {
  fs.cpSync(path.join(work, "dist"), out, { recursive: true }); // across file systems
}
console.log(`[i18n] ${lang} site written to ${path.relative(process.cwd(), out) || "."}`);
