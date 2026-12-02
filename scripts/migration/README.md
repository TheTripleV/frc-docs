# rst → MDX migration

One-shot tool used to convert wpilib-docs from Sphinx/reStructuredText to MDX. It is kept for
reference, for re-running the conversion on branches that were open during the migration, and
to migrate the translation catalogs (see `scripts/i18n/README.md`).

`rst2mdx.py` is a Sphinx builder: Sphinx parses the sources with all the original extensions
(including the `redown` markdown-ish preprocessor), resolves every `:ref:`, `:doc:`, `:term:`,
label and toctree, and the builder serialises the doctrees as MDX:

* directives that fetch things (`rli`, `wpilibrelease`, `contributors`, `toptranslators`) and the
  sphinx-design directives are replaced by components that keep their options
* links point to `.mdx` files with the anchors Sphinx generated (docutils ids are kept, so old
  deep links keep working); explicit labels that are not headings become `<span id>` anchors
* excluded documents (`exclude_patterns`) become `draft: true` pages, `:orphan:` becomes `orphan: true`
* toctrees go to the frontmatter (`toctree:`), the navigation is rebuilt from them
* every translatable node is recorded; with `MIGRATE_TRANSLATIONS` the existing `.po` files are
  converted to the new msgids

## Running it

```sh
# a checkout of the last reStructuredText version
git worktree add ../wpilib-docs-rst <last rst commit>
# (optional) the translations, to migrate them too
git clone https://github.com/wpilibsuite/wpilib-docs-translations ../wpilib-docs-translations

RST_SOURCE_DIR=../wpilib-docs-rst/source \
MIGRATE_TRANSLATIONS=../wpilib-docs-translations \
  scripts/migration/run.sh
```

`run.sh` uses [uv](https://docs.astral.sh/uv/) with the Sphinx dependencies in `pyproject.toml`.
It writes `_mdx_out/` (MDX, assets, `migration-report.txt`, `segments.json`, `locale/`) and
replaces `src/content/docs` with the result. After that, re-apply the hand-made changes of the
commit following the conversion (contributor guides) with `git checkout`.
