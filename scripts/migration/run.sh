#!/bin/sh
# Convert a reStructuredText checkout of wpilib-docs to MDX (see README.md).
#
#   RST_SOURCE_DIR=/path/to/old/wpilib-docs/source [MIGRATE_TRANSLATIONS=/path/to/wpilib-docs-translations] \
#     scripts/migration/run.sh
#
# Output: _mdx_out/ (MDX + assets, migration-report.txt, locale/ with migrated .po files),
# then copied into src/content/docs.
set -e
here="$(cd "$(dirname "$0")" && pwd)"
repo="$(cd "$here/../.." && pwd)"
src="${RST_SOURCE_DIR:-$repo/source}"
cd "$src"
uv run --project "$here" sphinx-build -b mdx -c "$here" -d "$repo/_mdx_out/.doctrees" . "$repo/_mdx_out" "$@" 2>&1 \
  | grep -v "RemovedInSphinx\|default, rebuild\|UV_NATIVE" | tail -15
rm -rf "$repo/src/content/docs" && mkdir -p "$repo/src/content"
cp -r "$repo/_mdx_out/src/content/docs" "$repo/src/content/docs"
