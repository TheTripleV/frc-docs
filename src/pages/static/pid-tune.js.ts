// Emits _static/pid-tune.js (a classic script, so it also works from file://).
import { transform } from "esbuild";
import { bundleSims } from "../../sims/controls/index.mjs";

export async function GET() {
  const { code } = await transform(bundleSims(), { minify: true, target: "es2019", charset: "utf8" });
  return new Response(code, { headers: { "Content-Type": "text/javascript" } });
}
