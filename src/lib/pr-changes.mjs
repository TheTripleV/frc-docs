// On Read the Docs pull request previews, list the pages changed by the PR at the top of the
// sidebar (was sphinxext-delta).
import { fetchJson } from "./remote.mjs";
import { loadDocs } from "./toctree.mjs";
import { github, isPrBuild } from "./site.mjs";

let result;
export async function prChangedDocs() {
  if (result) return result;
  result = [];
  const pr = process.env.READTHEDOCS_VERSION_NAME;
  if (!isPrBuild || !process.env.READTHEDOCS || !pr) return result;
  const docs = loadDocs();
  try {
    for (let page = 1; page <= 30; page++) {
      const files = await fetchJson(
        `https://api.github.com/repos/${github.user}/${github.repo}/pulls/${pr}/files?per_page=100&page=${page}`,
        { maxAgeMs: 0 },
      );
      for (const f of files) {
        if (f.status === "removed") continue;
        const m = f.filename.match(/^src\/content\/docs\/(.+)\.mdx$/);
        if (m && m[1] !== "index" && docs.has(m[1])) result.push({ docname: m[1], title: docs.get(m[1]).title });
      }
      if (files.length < 100) break;
    }
  } catch (e) {
    console.warn(`[wpilib-docs] could not list PR files: ${e}`);
  }
  return result;
}
