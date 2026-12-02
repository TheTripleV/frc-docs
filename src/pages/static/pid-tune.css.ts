import fs from "node:fs";
import path from "node:path";

export function GET() {
  return new Response(fs.readFileSync(path.resolve("src/sims/controls/pid-tune.css")), {
    headers: { "Content-Type": "text/css" },
  });
}
