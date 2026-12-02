#!/usr/bin/env node
// Keeps <RemoteCode> snippets (remote literal includes, "RLIs") pointing at the latest release
// (replaces the ghcr.io/starlight220/inspector action, which only understood `.. rli::`).
//
//   node scripts/rli-inspector.mjs          # report outdated / broken RLIs
//   node scripts/rli-inspector.mjs --fix    # bump versions and line numbers where the code is unchanged
//
// Configuration: .github/workflows/inspector.json ({sources: [{baseUrl, versionScheme, latestVersion}], ignoredFiles})
// In GitHub Actions the markdown report is exported as $REPORT and `up-to-date` as a step output.
import fs from "node:fs";
import path from "node:path";
import { fetchText, parseLines } from "../src/lib/remote.mjs";

const fix = process.argv.includes("--fix");
const config = JSON.parse(fs.readFileSync(process.env.INSPECTOR_CONFIG ?? ".github/workflows/inspector.json", "utf8"));
const ignored = new Set(config.ignoredFiles ?? []);
const walk = (d) =>
  fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(d, e.name);
    return e.isDirectory() ? walk(p) : e.name.endsWith(".mdx") ? [p] : [];
  });

const TAG = /<RemoteCode\b[^>]*?\/>/gs;
const attr = (tag, name) => tag.match(new RegExp(`\\b${name}="([^"]*)"`))?.[1];
const fmtLines = (nums) => {
  const out = [];
  for (let i = 0; i < nums.length; i++) {
    let j = i;
    while (j + 1 < nums.length && nums[j + 1] === nums[j] + 1) j++;
    out.push(i === j ? `${nums[i]}` : `${nums[i]}-${nums[j]}`);
    i = j;
  }
  return out.join(", ");
};

const outdated = [];
const fixed = [];
const broken = [];
for (const file of walk("src/content/docs")) {
  const rel = file.replace(/\\/g, "/");
  if (ignored.has(rel)) continue;
  let src = fs.readFileSync(file, "utf8");
  let changed = false;
  for (const tag of src.match(TAG) ?? []) {
    const url = attr(tag, "src");
    const source = config.sources.find((s) => url?.startsWith(s.baseUrl));
    if (!source) continue;
    const rest = url.slice(source.baseUrl.length);
    const m = rest.match(new RegExp(`^(${source.versionScheme})/(.*)$`));
    if (!m || m[1] === source.latestVersion) continue;
    const newUrl = `${source.baseUrl}${source.latestVersion}/${m[2]}`;
    const where = `${rel}: ${url}`;
    let oldText, newText;
    try {
      [oldText, newText] = await Promise.all([fetchText(url), fetchText(newUrl)]);
    } catch (e) {
      broken.push(`${where} (${e.message})`);
      continue;
    }
    const oldLines = oldText.split("\n");
    const newLines = newText.split("\n");
    const lines = attr(tag, "lines");
    const sel = lines ? parseLines(lines, oldLines.length) : oldLines.map((_, i) => i + 1);
    const snippet = sel.map((n) => oldLines[n - 1]);
    // find the same snippet in the new file (contiguous ranges only)
    let newSel = null;
    const contiguous = sel.every((n, i) => i === 0 || n === sel[i - 1] + 1);
    if (contiguous) {
      for (let start = 0; start + snippet.length <= newLines.length; start++) {
        if (snippet.every((l, k) => newLines[start + k] === l)) {
          newSel = snippet.map((_, k) => start + k + 1);
          break;
        }
      }
    } else if (sel.every((n) => newLines[n - 1] === oldLines[n - 1])) newSel = sel;
    if (!newSel) {
      outdated.push(`${where} — code changed in ${source.latestVersion}, needs a manual update`);
      continue;
    }
    if (fix) {
      let newTag = tag.replace(url, newUrl);
      if (lines) newTag = newTag.replace(`lines="${lines}"`, `lines="${fmtLines(newSel)}"`);
      src = src.replace(tag, newTag);
      changed = true;
      fixed.push(where);
    } else outdated.push(`${where} — can be updated automatically to ${source.latestVersion}`);
  }
  if (changed) fs.writeFileSync(file, src);
}

const report = [
  "# Inspector Report",
  fixed.length ? `\n## Updated (${fixed.length})\n${fixed.map((x) => `- ${x}`).join("\n")}` : "",
  outdated.length ? `\n## Outdated (${outdated.length})\n${outdated.map((x) => `- ${x}`).join("\n")}` : "",
  broken.length ? `\n## Invalid (${broken.length})\n${broken.map((x) => `- ${x}`).join("\n")}` : "",
  !outdated.length && !broken.length ? "\nAll RLIs are up to date." : "",
].join("\n");
console.log(report);
const upToDate = !outdated.length && !broken.length;
if (process.env.GITHUB_ENV) fs.appendFileSync(process.env.GITHUB_ENV, `REPORT<<EOF_REPORT\n${report}\nEOF_REPORT\n`);
if (process.env.GITHUB_OUTPUT) fs.appendFileSync(process.env.GITHUB_OUTPUT, `up-to-date=${upToDate}\n`);
