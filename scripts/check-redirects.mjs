#!/usr/bin/env node
// Every page that is deleted or renamed must get a redirect in src/redirects.txt
// (replaces `make rediraffecheckdiff`).
//   node scripts/check-redirects.mjs [base=origin/main]
import { execFileSync } from "node:child_process";
import fs from "node:fs";

const base = process.argv[2] ?? "origin/main";
const prefix = "src/content/docs/";
const diff = execFileSync("git", ["diff", "--name-status", "-M80%", `${base}...HEAD`], { encoding: "utf8" });
const redirects = new Set(
  fs
    .readFileSync("src/redirects.txt", "utf8")
    .split("\n")
    .filter((l) => l.trim() && !l.startsWith("#"))
    .map((l) => (l.match(/"([^"]+)"|(\S+)/) ?? [])[1] ?? l.split(/\s+/)[0])
    .map((p) => p.replace(/\.(rst|mdx|md)$/, "")),
);
const missing = [];
for (const line of diff.split("\n").filter(Boolean)) {
  const [status, from, to] = line.split("\t");
  if (!from?.startsWith(prefix) || !from.endsWith(".mdx")) continue;
  if (status === "D" || status.startsWith("R")) {
    const doc = from.slice(prefix.length).replace(/\.mdx$/, "");
    if (!redirects.has(doc)) missing.push(`"${doc}.mdx" "${to ? to.slice(prefix.length) : "<new page>.mdx"}"`);
  }
}
if (missing.length) {
  console.log("These pages were removed or renamed without a redirect. Append to src/redirects.txt:\n");
  console.log(missing.join("\n"));
  process.exit(1);
}
console.log("redirects OK");
