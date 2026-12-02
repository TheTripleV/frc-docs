/** Convert a content-collection id back into the Sphinx-style docname (path without extension). */
export function docnameFromId(id: string): string {
  return id;
}

/** Base-relative URL of a page, e.g. docs/software/index.html */
export function pageHref(docname: string): string {
  return `${import.meta.env.BASE_URL.replace(/\/?$/, "/")}${docname}.html`;
}
