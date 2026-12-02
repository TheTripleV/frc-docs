// Fetch remote files at build time with an on-disk cache (.cache/remote).
// Used by <RemoteCode> (the old remoteliteralinclude directive) and friends.
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

const cacheDir = path.resolve(".cache/remote");
const inflight = new Map();

/** github.com/<o>/<r>/raw/<ref>/<path> -> raw.githubusercontent.com (what GitHub redirects to anyway). */
export function rawUrl(url) {
  const m = url.match(/^https:\/\/github\.com\/([^/]+)\/([^/]+)\/(?:raw|blob)\/(.+)$/);
  return m ? `https://raw.githubusercontent.com/${m[1]}/${m[2]}/${m[3]}` : url;
}

/** Immutable URLs (tags / commit shas) are cached forever; others for a day. */
function isImmutable(url) {
  return /\/(v?\d[\w.-]*|[0-9a-f]{40})\//.test(url);
}

export async function fetchText(url, { headers = {}, maxAgeMs } = {}) {
  const real = rawUrl(url);
  const key = crypto.createHash("sha1").update(real).digest("hex");
  const file = path.join(cacheDir, key);
  const age = maxAgeMs ?? (isImmutable(real) ? Infinity : 24 * 3600 * 1000);
  if (fs.existsSync(file) && Date.now() - fs.statSync(file).mtimeMs < age) return fs.readFileSync(file, "utf8");
  if (inflight.has(real)) return inflight.get(real);
  const p = (async () => {
    let lastErr;
    for (let attempt = 0; attempt < 4; attempt++) {
      try {
        const res = await fetch(real, { headers });
        if (!res.ok) throw new Error(`HTTP ${res.status} for ${real}`);
        const text = await res.text();
        fs.mkdirSync(cacheDir, { recursive: true });
        fs.writeFileSync(file, text);
        return text;
      } catch (e) {
        lastErr = e;
        await new Promise((r) => setTimeout(r, 500 * 2 ** attempt));
      }
    }
    if (fs.existsSync(file)) return fs.readFileSync(file, "utf8"); // stale is better than nothing
    throw lastErr;
  })();
  inflight.set(real, p);
  return p;
}

export async function fetchJson(url, opts = {}) {
  const headers = { Accept: "application/vnd.github+json", ...(opts.headers ?? {}) };
  if (url.startsWith("https://api.github.com/") && process.env.GITHUB_TOKEN) {
    try {
      return JSON.parse(
        await fetchText(url, { ...opts, headers: { ...headers, Authorization: `Bearer ${process.env.GITHUB_TOKEN}` } }),
      );
    } catch {
      // fall back to an anonymous request (e.g. an invalid or under-scoped token)
    }
  }
  return JSON.parse(await fetchText(url, { ...opts, headers }));
}

/** Parse a Sphinx-style line spec ("1-5,10,20-") into sorted 1-based line numbers. */
export function parseLines(spec, total) {
  const out = [];
  for (const part of String(spec).split(",")) {
    const p = part.trim();
    if (!p) continue;
    const m = p.match(/^(\d*)\s*-\s*(\d*)$/);
    if (m) {
      const a = m[1] ? +m[1] : 1;
      const b = m[2] ? +m[2] : total;
      for (let i = a; i <= Math.min(b, total); i++) out.push(i);
    } else out.push(+p);
  }
  return out;
}

/** Apply literalinclude-style options and return {code, startLine}. */
export function selectCode(text, o) {
  let lines = text.replace(/\r\n/g, "\n").split("\n");
  if (lines.at(-1) === "") lines.pop();
  let numbered = lines.map((l, i) => [i + 1, l]);
  if (o.lines) {
    const keep = new Set(parseLines(o.lines, lines.length));
    numbered = numbered.filter(([n]) => keep.has(n));
  }
  const findIdx = (needle) => numbered.findIndex(([, l]) => l.includes(needle));
  if (o.startAt != null || o.startAfter != null) {
    const i = findIdx(o.startAt ?? o.startAfter);
    if (i < 0) throw new Error(`start marker not found: ${o.startAt ?? o.startAfter}`);
    numbered = numbered.slice(o.startAt != null ? i : i + 1);
  }
  if (o.endAt != null || o.endBefore != null) {
    const i = findIdx(o.endAt ?? o.endBefore);
    if (i < 0) throw new Error(`end marker not found: ${o.endAt ?? o.endBefore}`);
    numbered = numbered.slice(0, o.endAt != null ? i + 1 : i);
  }
  let out = numbered.map(([, l]) => l);
  if (o.dedent) {
    const n = +o.dedent;
    out = out.map((l) => l.slice(Math.min(n, l.length - l.trimStart().length)));
  }
  if (o.tabWidth) out = out.map((l) => l.replace(/\t/g, " ".repeat(+o.tabWidth)));
  if (o.prepend) out.unshift(o.prepend);
  if (o.append) out.push(o.append);
  return { code: out.join("\n"), startLine: numbered[0]?.[0] ?? 1 };
}
