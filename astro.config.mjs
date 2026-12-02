// @ts-check
import fs from "node:fs";
import { defineConfig } from "astro/config";
import starlight from "@astrojs/starlight";
import { unified } from "@astrojs/markdown-remark";
import remarkMath from "remark-math";
import rehypeKatex from "rehype-katex";
import {
  remarkAdmonitions,
  remarkAutoImport,
  remarkCodeTabs,
  remarkHeadingIds,
  remarkLinks,
  remarkLocalAssets,
} from "./src/plugins/remark-wpilib.mjs";
import { canonicalBase, github, language, languages, ogImage, project, siteUrl } from "./src/lib/site.mjs";

const lang = languages[language] ?? languages.en;

// Components usable in every .mdx file without an import statement.
const components = Object.fromEntries(
  fs
    .readdirSync(new URL("./src/components/", import.meta.url))
    .filter((f) => f.endsWith(".astro"))
    .map((f) => [f.replace(/\.astro$/, ""), new URL(`./src/components/${f}`, import.meta.url).pathname]),
);

const base = canonicalBase;

export default defineConfig({
  site: siteUrl,
  base,
  // Keep the Sphinx URL scheme: docs/foo/bar.html and docs/foo/index.html
  build: { format: "file", assets: "_astro" },
  trailingSlash: "ignore",
  // Prefetching is useless offline and noisy on RTD.
  prefetch: false,
  devToolbar: { enabled: false },
  markdown: {
    processor: unified({
      remarkPlugins: [
        remarkMath,
        remarkAdmonitions,
        remarkCodeTabs,
        remarkHeadingIds,
        [remarkLinks, { base }],
        remarkLocalAssets,
        [remarkAutoImport, { components }],
      ],
      rehypePlugins: [[rehypeKatex, { strict: false }]],
      // Sphinx rendered footnotes without a "Footnotes" heading in the table of contents
      remarkRehype: { footnoteLabelTagName: "p" },
    }),
  },
  image: {
    // equivalent of photofinish: responsive, optimised images
    responsiveStyles: false,
  },
  vite: {
    build: { assetsInlineLimit: 0 },
  },
  integrations: [
    starlight({
      title: project,
      logo: { src: "./src/assets/wpilibDocsLogo.png", replacesTitle: true },
      favicon: "/FIRSTicon_RGB_withTM.ico",
      defaultLocale: "root",
      locales: { root: { label: lang.label, lang: lang.lang, dir: lang.dir ?? "ltr" } },
      editLink: { baseUrl: `https://github.com/${github.user}/${github.repo}/edit/${github.branch}/` },
      lastUpdated: fs.existsSync(".git") && !process.env.DOCS_NO_GIT,
      pagefind: false,
      tableOfContents: { minHeadingLevel: 2, maxHeadingLevel: 4 },
      customCss: ["katex/dist/katex.min.css", "./src/styles/wpilib.css"],
      expressiveCode: {
        themes: ["github-dark", "github-light"],
        styleOverrides: { borderRadius: "0.3rem" },
        defaultProps: { wrap: false },
      },
      components: {
        Head: "./src/overrides/Head.astro",
        Sidebar: "./src/overrides/Sidebar.astro",
        Pagination: "./src/overrides/Pagination.astro",
        Search: "./src/overrides/Search.astro",
        Banner: "./src/overrides/Banner.astro",
        Header: "./src/overrides/Header.astro",
        Footer: "./src/overrides/Footer.astro",
      },
      head: [
        { tag: "meta", attrs: { name: "theme-color", content: "#003974" } },
        { tag: "meta", attrs: { property: "og:image", content: ogImage } },
        { tag: "meta", attrs: { property: "og:ignore_canonical", content: "true" } },
        {
          tag: "meta",
          attrs: { name: "google-site-verification", content: "xcmdxM0KzMYiAOeJzyF_l2Tn3AHGzPICs9_vX6q2nwM" },
        },
      ],
      social: [{ icon: "github", label: "GitHub", href: `https://github.com/${github.user}/${github.repo}` }],
      disable404Route: true,
    }),
  ],
});
