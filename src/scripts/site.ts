// Small site-wide behaviours (bundled into every page).

// Open external links in a new tab (was js/external-links-new-tab.js)
for (const a of document.querySelectorAll<HTMLAnchorElement>(".sl-markdown-content a[href]")) {
  if (/^https?:/.test(a.getAttribute("href") ?? "") && a.host !== location.host) {
    a.target = "_blank";
    a.rel = "noopener";
  }
}

// When the docs are installed locally by the WPILib installer (~/wpilib/YEAR/documentation/...),
// point API documentation links at the locally installed API docs (was js/api-docs-redirect.js).
{
  const online = "https://github.wpilib.org/allwpilib/docs/release/";
  const m = location.href.match(/.*wpilib(?<sep>\/|\\)[0-9]{4}\k<sep>documentation\k<sep>/);
  if (m) {
    for (const a of document.links) {
      if (a.href.startsWith(online)) a.href = m[0] + a.href.substring(online.length);
    }
  }
}

// Glossary tooltips (was sphinx-hoverxref)
{
  const links = document.querySelectorAll<HTMLAnchorElement>("a.term[data-term]");
  const base = document.querySelector<HTMLElement>("wpilib-search")?.dataset.base ?? "./";
  let loaded: Promise<Record<string, string>> | undefined;
  const load = () =>
    (loaded ??= new Promise((resolve) => {
      const s = document.createElement("script");
      s.src = new URL("static/glossary.js", new URL(base, location.href)).href;
      s.onload = () => resolve((window as any).__WPILIB_GLOSSARY__ ?? {});
      s.onerror = () => resolve({});
      document.head.append(s);
    }));
  let tip: HTMLDivElement | undefined;
  let timer: number | undefined;
  const hide = () => {
    clearTimeout(timer);
    tip?.remove();
    tip = undefined;
  };
  for (const a of links) {
    a.addEventListener("mouseenter", () => {
      timer = window.setTimeout(async () => {
        const html = (await load())[a.dataset.term!];
        if (!html) return;
        hide();
        tip = document.createElement("div");
        tip.className = "wpilib-tooltip";
        tip.role = "tooltip";
        tip.innerHTML = html;
        document.body.append(tip);
        const r = a.getBoundingClientRect();
        const rtl = document.documentElement.dir === "rtl";
        const left = rtl ? r.left + scrollX - tip.offsetWidth - 8 : r.right + scrollX + 8;
        tip.style.left = `${Math.max(8, Math.min(left, scrollX + innerWidth - tip.offsetWidth - 8))}px`;
        tip.style.top = `${r.top + scrollY}px`;
      }, 300);
    });
    a.addEventListener("mouseleave", hide);
    a.addEventListener("focus", () => a.dispatchEvent(new Event("mouseenter")));
    a.addEventListener("blur", hide);
  }
}
