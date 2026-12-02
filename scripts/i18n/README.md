# Translations (gettext / Transifex)

Translations keep the workflow the Sphinx site had: one gettext catalog per page, translated on
[Transifex](https://explore.transifex.com/wpilib/wpilib-docs/) and stored in
[wpilib-docs-translations](https://github.com/wpilibsuite/wpilib-docs-translations)
(`locale/<lang>/LC_MESSAGES/<page>.po`, the same layout as `sphinx-build -b gettext` with
`gettext_compact = False`).

| Sphinx                                         | Now                                                         |
| ---------------------------------------------- | ----------------------------------------------------------- |
| `sphinx-build -b gettext source locale/pot`    | `node scripts/i18n/extract.mjs locale/pot`                  |
| `sphinx-build -D language=es -b html . out`    | `node scripts/i18n/build-lang.mjs es --locale locale --out out` |

* `segments.mjs` splits a page into messages: paragraphs, headings, list items, table cells,
  `<dt>`/`<summary>`/button texts, admonition titles, image alt texts, the page title and toctree
  captions. A msgid is the exact Markdown source of the message, so translators keep links and
  markup (`**bold**`, `` `code` ``, `[text](./page.mdx)`, `<Gui>File</Gui>`, `$math$`).
* `translate.mjs` replaces every message that has a (non fuzzy) translation. Translations that are
  not valid inline MDX are ignored (the English text is kept) and reported. Translated headings
  keep the English anchor, so links between pages keep working.
* `build-lang.mjs` mirrors the project into `.build/<lang>/` (Starlight always reads
  `src/content/docs`), translates the pages there and builds with `DOCS_LANGUAGE=<lang>`
  (UI strings, right-to-left layout for Hebrew, `hreflang`, canonical URLs).

## Changes for wpilib-docs-translations

`translations-repo/` contains drop-in replacements for the translations repository:

* `update.sh` → `scripts/update.sh`: POT files are extracted with Node instead of Sphinx; the
  `.tx/config` generation (`sphinx-intl`), `tx push` and `tx pull` are unchanged.
* `readthedocs.yml` → `readthedocs.yml`: builds a language with `build-lang.mjs`.

## Keeping the existing translations

The msgids change from reStructuredText to Markdown, so the existing catalogs must be migrated
once, otherwise Transifex would only offer them as translation memory suggestions.
`scripts/migration/rst2mdx.py` does it: for every translatable node it parses the old
reStructuredText msgstr with Sphinx and renders it to Markdown exactly like the page itself
(≈96 % of the reviewed translations of every language map 1:1 onto the new msgids; the rest
are mostly strings that no longer exist on their own, e.g. pure numbers in tables).

1. Merge this repository's migration, update the `wpilib-docs` submodule of the translations repo.
2. Run the migration with `MIGRATE_TRANSLATIONS=<translations checkout>` (see
   `scripts/migration/README.md`); copy `_mdx_out/locale/<lang>` over `locale/<lang>` of the
   translations repository (the `# Translators:` headers are preserved).
3. Generate the new templates (`update.sh` without `tx pull`), then push sources and the migrated
   translations once: `tx push --source && tx push --translation --force`.
4. Resume the normal schedule (`update.sh`).
