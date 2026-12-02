# Sphinx configuration used only by the rst -> mdx migration (see README.md).
import os
import sys

_here = os.path.dirname(os.path.abspath(__file__))
# the Sphinx sources to convert: a checkout of wpilib-docs from before the migration
_src = os.path.abspath(os.environ.get("RST_SOURCE_DIR", os.path.join(_here, "..", "..", "source")))
os.chdir(_src)
exec(open(os.path.join(_src, "conf.py")).read())
sys.path.insert(0, _here)

# extensions that only matter for HTML/LaTeX output or hit the network
for _ext in (
    "sphinxext.photofinish",
    "sphinx_build_compatibility.extension",
    "sphinxext.delta",
    "versionwarning.extension",
    "hoverxref.extension",
    "notfound.extension",
    "sphinx_last_updated_by_git",
    "sphinx_contributors",
    "sphinxext.toptranslators",
):
    if _ext in extensions:
        extensions.remove(_ext)
extensions.append("rst2mdx")
smartquotes = False
templates_path = []
html_static_path = []

# convert the excluded documents too; they become `draft: true` pages
rst2mdx_drafts = list(exclude_patterns)
exclude_patterns = []
