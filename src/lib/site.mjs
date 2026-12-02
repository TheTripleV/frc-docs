// Central site configuration (the equivalent of the old Sphinx conf.py settings).
export const project = "WPILib Documentation";
export const version = "2027";
export const copyright =
  "2026, FIRST and other WPILib Contributors. This work is licensed under a Creative Commons Attribution 4.0 International License";

/** Languages that wpilib-docs supports (each one is a separate build, as on Read the Docs). */
export const languages = {
  en: { label: "English", lang: "en" },
  es: { label: "Español", lang: "es" },
  fr: { label: "Français", lang: "fr" },
  he: { label: "עברית", lang: "he", dir: "rtl" },
  pt: { label: "Português", lang: "pt" },
  tr: { label: "Türkçe", lang: "tr" },
  zh_CN: { label: "简体中文", lang: "zh-CN" },
};

/** Language of the current build: DOCS_LANGUAGE, or Read the Docs' READTHEDOCS_LANGUAGE. */
export const language = (process.env.DOCS_LANGUAGE || process.env.READTHEDOCS_LANGUAGE || "en").replace("-", "_");

export const siteUrl = "https://docs.wpilib.org";
/** Canonical base: like Sphinx's html_baseurl, every version points at /<lang>/stable/. */
export const canonicalBase = `/${language.replace("_", "-").toLowerCase() === "zh-cn" ? "zh-cn" : language}/stable/`;

export const github = { user: "wpilibsuite", repo: "wpilib-docs", branch: "main" };

/** True for pull request preview builds (the old Sphinx "prbuild" tag). */
export const isPrBuild =
  process.env.READTHEDOCS_VERSION_TYPE === "external" || process.env.GITHUB_EVENT_NAME === "pull_request";

/** intersphinx_mapping */
export const intersphinx = {
  robotpy: "https://robotpy.readthedocs.io/projects/robotpy/en/2027.0.0a8/",
};

export const ogImage = "https://raw.githubusercontent.com/wpilibsuite/branding/main/export/png/wpilib-icon-256.png";

/** The banner shown on the "latest" version (versionwarning_messages). */
export const latestWarning = {
  title: "Warning!",
  html: 'The documentation you are currently viewing is for the Systemcore Alpha Test. Please see the <a href="https://docs.wpilib.org" data-stable-link>stable</a> version for the current release of WPILib.',
};

/** Image size limit (KB) for `npm run sizecheck`, with exclusions. */
export const imageSizeExclusions = [
  "docs/networking/networking-introduction/diagrams/mixing-static-dynamic.drawio.svg",
  "docs/software/vision-processing/wpilibpi/diagrams/vision-code-on-a-coprocessor.drawio.svg",
  "docs/software/vision-processing/introduction/diagrams/vision-code-on-a-coprocessor.drawio.svg",
  "docs/controls-overviews/images/frc-control-system-layout.svg",
  "docs/controls-overviews/images/frc-control-system-layout-rev.svg",
  "docs/controls-overviews/images/frc-control-system-layout-basic.svg",
];
