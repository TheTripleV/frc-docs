// Port of docutils.nodes.make_id, so heading anchors stay identical to the ones
// the Sphinx build produced (lots of external links point at them).
const translate = {
  248: "o",
  273: "d",
  295: "h",
  305: "i",
  322: "l",
  359: "t",
  384: "b",
  387: "b",
  392: "c",
  396: "d",
  402: "f",
  409: "k",
  410: "l",
  414: "n",
  421: "p",
  427: "t",
  429: "t",
  436: "y",
  438: "z",
  485: "g",
  549: "z",
  564: "l",
  565: "n",
  566: "t",
  567: "j",
  572: "c",
  575: "s",
  576: "z",
  583: "e",
  585: "j",
  587: "q",
  589: "r",
  591: "y",
};
const digraphs = { 223: "sz", 230: "ae", 339: "oe", 568: "db", 569: "qp" };

export function makeId(text) {
  let id = text.toLowerCase();
  id = Array.from(id)
    .map((ch) => digraphs[ch.codePointAt(0)] ?? translate[ch.codePointAt(0)] ?? ch)
    .join("");
  id = id.normalize("NFKD").replace(/[^\x00-\x7f]/g, "");
  id = id.split(/\s+/).filter(Boolean).join(" ");
  id = id.replace(/[^a-z0-9]+/g, "-");
  id = id.replace(/^[-0-9]+|-+$/g, "");
  return id;
}

/** Unique id for a heading in a page: like docutils, duplicates get a numeric suffix. */
export function uniqueId(id, used) {
  if (!id) id = "section";
  let out = id;
  for (let n = 1; used.has(out); n++) out = `${id}-${n}`;
  used.add(out);
  return out;
}
