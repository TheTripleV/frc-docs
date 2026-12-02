"""
One-shot migration tool: converts the Sphinx/reStructuredText sources of
wpilib-docs into MDX for the Astro/Starlight site.

It runs *inside* Sphinx (as a builder) so that every rst construct is parsed
by the real docutils/Sphinx machinery (including the old "redown" markdown-ish
preprocessor, substitutions, autosectionlabel, glossary, std-domain labels...)
and then serialises the doctrees as MDX.

It also migrates the existing gettext (.po) translations so that the work
already done on Transifex keeps working: for every translatable node the
original rst msgid/msgstr pair is re-rendered to the new MDX msgid/msgstr.

Usage (see scripts/migration/README.md):

    cd source && uv run sphinx-build -b mdx -c ../scripts/migration . ../_mdx_out
"""

from __future__ import annotations

import json
import os
import re
import shutil
from collections import Counter, defaultdict
from pathlib import Path, PurePosixPath
from typing import Any, Callable

from docutils import nodes
from docutils.parsers.rst import Directive, directives
from docutils.statemachine import StringList
from sphinx import addnodes
from sphinx.application import Sphinx
from sphinx.builders import Builder
from sphinx.directives.other import TocTree
from sphinx.util import logging
from sphinx.util.docutils import SphinxDirective
from sphinx.util.nodes import extract_messages, nested_parse_with_titles

logger = logging.getLogger("rst2mdx")

# --------------------------------------------------------------------------
# Custom node used by overridden directives: an MDX/JSX component
# --------------------------------------------------------------------------


class jsx(nodes.Element, nodes.General):
    """<Name {props}>children</Name>"""


class jsx_text(nodes.Element, nodes.General):
    """A JSX element whose children are inline (phrasing) content: <summary>x</summary>"""


def jsx_node(name: str, props: dict | None = None, **kw) -> jsx:
    n = jsx()
    n["name"] = name
    n["props"] = {k: v for k, v in (props or {}).items() if v is not None}
    n.update_all_atts(kw) if kw else None
    return n


def camel(s: str) -> str:
    parts = re.split(r"[-_]", s)
    return parts[0] + "".join(p.title() for p in parts[1:])


class GenericComponent(SphinxDirective):
    """Base for directives that become a single JSX component."""

    component = ""
    has_content = False
    optional_arguments = 1
    final_argument_whitespace = True
    arg_prop = "src"
    rename: dict[str, str] = {}
    drop: set[str] = set()

    def props(self) -> dict:
        p: dict[str, Any] = {}
        if self.arguments and self.arg_prop:
            p[self.arg_prop] = self.arguments[0].strip()
        for k, v in self.options.items():
            if k in self.drop:
                continue
            key = self.rename.get(k, camel(k))
            p[key] = True if v in (None, "") else v
        return p

    def run(self):
        n = jsx_node(self.component, self.props())
        n.source, n.line = self.get_source_info()
        if self.has_content and self.content:
            nested_parse_with_titles(self.state, self.content, n)
        return [n]


def flag_spec(names):
    return {k: directives.unchanged for k in names}


class RemoteLiteralInclude(GenericComponent):
    component = "RemoteCode"
    required_arguments = 1
    optional_arguments = 0
    option_spec = flag_spec(
        [
            "dedent",
            "linenos",
            "lineno-start",
            "lineno-match",
            "tab-width",
            "language",
            "encoding",
            "pyobject",
            "lines",
            "start-after",
            "end-before",
            "start-at",
            "end-at",
            "prepend",
            "append",
            "emphasize-lines",
            "caption",
            "class",
            "name",
            "diff",
        ]
    )
    rename = {"language": "lang", "caption": "title"}
    drop = {"encoding", "name", "class"}


class YouTube(GenericComponent):
    component = "YouTube"
    required_arguments = 1
    optional_arguments = 0
    arg_prop = "id"
    option_spec = flag_spec(
        ["width", "height", "aspect", "align", "url_parameters", "privacy_mode"]
    )


class Video(GenericComponent):
    component = "Video"
    required_arguments = 1
    optional_arguments = 0
    option_spec = flag_spec(
        [
            "alt",
            "autoplay",
            "nocontrols",
            "controlslist",
            "height",
            "loop",
            "muted",
            "poster",
            "preload",
            "width",
            "class",
            "playsinline",
            "align",
            "caption",
            "figwidth",
        ]
    )

    def props(self):
        p = super().props()
        p["src"] = "./" + str(
            PurePosixPath(os.path.relpath(self.arguments[0], ".")).as_posix()
        ).lstrip("./")
        return p


class WpilibRelease(GenericComponent):
    component = "WpilibRelease"
    required_arguments = 1
    optional_arguments = 0
    arg_prop = "version"
    has_content = True
    option_spec = {}


class Contributors(GenericComponent):
    component = "Contributors"
    required_arguments = 1
    optional_arguments = 0
    arg_prop = "repo"
    option_spec = flag_spec(["limit", "order", "exclude", "avatars", "contributions"])


class TopTranslators(GenericComponent):
    component = "TopTranslators"
    required_arguments = 1
    optional_arguments = 0
    arg_prop = "repo"
    option_spec = flag_spec(["limit", "locale", "order", "hide_contributions"])

    def props(self):
        p = super().props()
        if "hideContributions" in p:
            p["hideContributions"] = "true" in str(p["hideContributions"]).lower()
        return p


class TabSet(GenericComponent):
    component = "Tabs"
    has_content = True
    optional_arguments = 0
    option_spec = flag_spec(["sync-group", "class"])
    rename = {"sync-group": "syncGroup"}
    drop = {"class"}


class TabItem(GenericComponent):
    component = "TabItem"
    has_content = True
    required_arguments = 1
    optional_arguments = 0
    arg_prop = "label"
    option_spec = flag_spec(
        ["sync", "selected", "name", "class-container", "class-label", "class-content"]
    )
    drop = {"name", "class-container", "class-label", "class-content"}


class TabSetCode(GenericComponent):
    component = "CodeTabs"
    has_content = True
    optional_arguments = 0
    option_spec = flag_spec(["no-sync", "sync-group", "class"])
    drop = {"class"}


class Grid(GenericComponent):
    component = "Grid"
    has_content = True
    optional_arguments = 1
    arg_prop = "cols"
    option_spec = flag_spec(
        ["gutter", "margin", "padding", "outline", "reverse", "class-container", "class-row"]
    )
    drop = {"class-container", "class-row", "margin", "padding"}


HEADER_COLOR_RE = re.compile(r"sd-bg-(\w+)")


class GridItemCard(GenericComponent):
    component = "Card"
    has_content = True
    optional_arguments = 1
    arg_prop = "title"
    option_spec = flag_spec(
        [
            "columns",
            "margin",
            "padding",
            "child-direction",
            "child-align",
            "class-item",
            "width",
            "text-align",
            "img-background",
            "img-top",
            "img-bottom",
            "img-alt",
            "link",
            "link-type",
            "link-alt",
            "shadow",
            "class-card",
            "class-header",
            "class-body",
            "class-title",
            "class-footer",
            "class-img-top",
            "class-img-bottom",
        ]
    )

    def run(self):
        props = {}
        hc = self.options.get("class-header", "")
        if m := HEADER_COLOR_RE.search(hc or ""):
            props["header"] = m.group(1)
        card = jsx_node("Card", props)
        # split content into header ^^^ / body / +++ footer (sphinx-design syntax)
        header, body, footer = [], [], []
        cur = body
        lines = list(self.content)
        offsets = list(self.content.items)
        sections = {"header": [], "body": [], "footer": []}
        mode = "body"
        has_header = any(l.strip().startswith("^^^") for l in lines)
        if has_header:
            mode = "header"
        for line, off in zip(lines, offsets):
            if line.strip().startswith("^^^") and mode == "header":
                mode = "body"
                continue
            if line.strip().startswith("+++"):
                mode = "footer"
                continue
            sections[mode].append((line, off))
        if self.arguments:
            t = jsx_node("CardTitle")
            self.state.nested_parse(StringList([self.arguments[0]]), 0, t)
            card += t
        for key, comp in (("header", "CardHeader"), ("body", None), ("footer", "CardFooter")):
            items = sections[key]
            if not items or not any(l.strip() for l, _ in items):
                continue
            sl = StringList([l for l, _ in items], items=[o for _, o in items])
            target = jsx_node(comp) if comp else card
            nested_parse_with_titles(self.state, sl, target)
            if comp:
                card += target
        return [card]


class ButtonRef(GenericComponent):
    component = "ButtonLink"
    has_content = True
    required_arguments = 1
    optional_arguments = 0
    arg_prop = "href"
    option_spec = flag_spec(
        ["ref-type", "color", "outline", "align", "expand", "click-parent", "tooltip", "shadow", "class"]
    )
    drop = {"class", "click-parent", "ref-type"}
    is_ref = True

    def run(self):
        [n] = super().run()
        if self.is_ref:
            n["ref_target"] = self.arguments[0].strip()
            n["ref_doc"] = self.env.docname
        return [n]


class ButtonLink(ButtonRef):
    is_ref = False


class Collapse(SphinxDirective):
    has_content = True
    required_arguments = 1
    final_argument_whitespace = True
    option_spec = {"class": directives.unchanged, "open": directives.flag}

    def run(self):
        d = jsx_node("details", {"open": True} if "open" in self.options else {})
        s = jsx_text()
        s["name"] = "summary"
        s["props"] = {}
        textnodes, _ = self.state.inline_text(self.arguments[0], self.lineno)
        para = nodes.paragraph(self.arguments[0], "", *textnodes)
        s += para
        d += s
        nested_parse_with_titles(self.state, self.content, d)
        return [d]


class MimicToc(TocTree):
    def run(self):
        ret = super().run()
        for n in ret:
            for t in n.findall(addnodes.toctree):
                t["mimic"] = True
        return ret


# --------------------------------------------------------------------------
# helpers
# --------------------------------------------------------------------------

LANG_LABELS = {
    "java": "Java",
    "c++": "C++",
    "cpp": "C++",
    "python": "Python",
    "py": "Python",
    "kotlin": "Kotlin",
    "c": "C",
}

_non_id = re.compile(r"[^a-z0-9]+")
_non_id_ends = re.compile(r"^[-0-9]+|-+$")


def make_id(s: str) -> str:
    return nodes.make_id(s)


def yaml_str(s: str) -> str:
    return json.dumps(s, ensure_ascii=False)


def js_prop(k: str, v: Any) -> str:
    if v is True:
        return k
    if isinstance(v, bool):
        return f"{k}={{false}}"
    if isinstance(v, (int, float)):
        return f"{k}={{{v}}}"
    v = str(v)
    if re.fullmatch(r"-?\d+(\.\d+)?", v):
        return f"{k}={{{v}}}"
    if '"' in v or "\n" in v or "\\" in v:
        return f"{k}={{{json.dumps(v, ensure_ascii=False)}}}"
    return f'{k}="{v}"'


def jsx_open(name: str, props: dict, selfclose=False) -> str:
    ps = " ".join(js_prop(k, v) for k, v in props.items())
    return f"<{name}{' ' + ps if ps else ''}{' />' if selfclose else '>'}"


def escape_text(t: str, table=False) -> str:
    t = t.replace("\\", "\\\\")
    out = []
    n = len(t)
    for i, ch in enumerate(t):
        if ch in "`*[]<>{}$~":
            out.append("\\" + ch)
        elif ch == "_":
            prev = t[i - 1] if i > 0 else " "
            nxt = t[i + 1] if i + 1 < n else " "
            if prev.isalnum() and nxt.isalnum():
                out.append(ch)
            else:
                out.append("\\_")
        elif ch == "&" and re.match(r"&#?\w+;", t[i:]):
            out.append("\\&")
        elif ch == "|" and table:
            out.append("\\|")
        else:
            out.append(ch)
    return "".join(out)


def escape_line_start(s: str) -> str:
    """Escape constructs that only matter at the start of a block."""
    if re.match(r"^(#{1,6}(\s|$)|[-+*](\s|$)|>|=+$|-+$)", s):
        return "\\" + s
    m = re.match(r"^(\d+)([.)])(\s|$)", s)
    if m:
        return m.group(1) + "\\" + s[len(m.group(1)) :]
    return s


def code_span(t: str) -> str:
    t = t.replace("\n", " ")
    ticks = 1
    while "`" * ticks in t:
        ticks += 1
    fence = "`" * ticks
    if t.startswith("`") or t.endswith("`") or (t.startswith(" ") and t.endswith(" ") and t.strip()):
        return f"{fence} {t} {fence}"
    return f"{fence}{t}{fence}"


def url_dest(u: str) -> str:
    if re.search(r"\s", u) or u.count("(") != u.count(")") or "<" in u or ">" in u:
        return "<" + u.replace("<", "%3C").replace(">", "%3E") + ">"
    return u


def indent(text: str, prefix: str, first: str | None = None) -> str:
    lines = text.split("\n")
    out = []
    for i, line in enumerate(lines):
        p = first if (i == 0 and first is not None) else prefix
        out.append((p + line) if line.strip() else (p.rstrip() if p.strip() else ""))
    return "\n".join(out)


def strip_outer_spaces(inner: str) -> tuple[str, str, str]:
    m = re.match(r"^(\s*)(.*?)(\s*)$", inner, re.S)
    return m.group(1), m.group(2), m.group(3)


ADMONITION_TYPES = {
    nodes.note: "note",
    nodes.tip: "tip",
    nodes.hint: "hint",
    nodes.important: "important",
    nodes.warning: "warning",
    nodes.caution: "caution",
    nodes.attention: "attention",
    nodes.danger: "danger",
    nodes.error: "error",
    addnodes.seealso: "seealso",
}


# --------------------------------------------------------------------------
# Builder
# --------------------------------------------------------------------------


class Unhandled(Exception):
    pass


class MdxBuilder(Builder):
    name = "mdx"
    format = "mdx"
    epilog = "MDX output written to %(outdir)s"
    allow_parallel = False

    def init(self):
        self.report = Counter()
        self.problems: list[str] = []
        self.segments: dict[str, list] = {}
        self.pot_check: dict[str, list[str]] = {}
        self.toctrees: dict[str, list] = {}

    def get_outdated_docs(self):
        return self.env.found_docs

    def get_target_uri(self, docname, typ=None):
        return docname

    def prepare_writing(self, docnames):
        std = self.env.domains["std"]
        self.labels = std.labels  # label -> (docname, labelid, sectname)
        self.anonlabels = std.anonlabels  # label -> (docname, labelid)
        self.terms = {k: v for k, v in std._terms.items()} if hasattr(std, "_terms") else {}
        # ids per doc that something links to
        self.needed_ids = defaultdict(set)
        for _, (doc, lid, *_r) in list(self.labels.items()) + list(self.anonlabels.items()):
            if lid:
                self.needed_ids[doc].add(lid)

    # -- paths ------------------------------------------------------------
    def out_path(self, docname: str) -> Path:
        return Path(self.outdir) / "src/content/docs" / (docname + ".mdx")

    def rel_doc_link(self, fromdoc: str, todoc: str, anchor: str | None = None) -> str:
        if fromdoc == todoc:
            return f"#{anchor}" if anchor else "#"
        rel = os.path.relpath(todoc + ".mdx", os.path.dirname(fromdoc) or ".")
        rel = PurePosixPath(Path(rel).as_posix()).as_posix()
        if not rel.startswith("."):
            rel = "./" + rel
        return rel + (f"#{anchor}" if anchor else "")

    def anchor_for(self, docname: str, labelid: str) -> str | None:
        top = self.top_ids.get(docname, set())
        return None if labelid in top else labelid

    # -- main -----------------------------------------------------------------
    def write_doc(self, docname, _doctree):
        doctree = self.env.get_doctree(docname)
        self.docname = docname
        self.cur_segments = []
        self.visible_toc_count = 0
        self.toc_list = []
        self.head_meta = []
        self.title = None
        self.used_heading_ids = set()
        for node, msg in extract_messages(doctree):
            self.msg_index.setdefault(id(node), []).append(msg)
        self.seg_renderers = {}
        try:
            body = self.render_children_blocks(doctree, level=0)
        except Unhandled as e:
            self.problems.append(f"{docname}: UNHANDLED {e}")
            return
        fm = ["---"]
        fm.append(f"title: {yaml_str(self.title or docname)}")
        from fnmatch import fnmatch

        if any(fnmatch(docname + ".rst", pat) for pat in self.config.rst2mdx_drafts):
            fm.append("draft: true")
        if "orphan" in self.env.metadata.get(docname, {}):
            fm.append("orphan: true")
        if self.head_meta:
            fm.append("head:")
            for name, content in self.head_meta:
                fm.append("  - tag: meta")
                fm.append("    attrs:")
                fm.append(f"      name: {yaml_str(name)}")
                fm.append(f"      content: {yaml_str(content)}")
        if self.toc_list:
            fm.append("toctree:")
            for t in self.toc_list:
                first = True
                for k in ("caption", "maxdepth", "hidden", "titlesonly", "mimic"):
                    v = t.get(k)
                    if v in (None, False):
                        continue
                    vv = yaml_str(v) if isinstance(v, str) else (str(v).lower() if isinstance(v, bool) else v)
                    fm.append(("  - " if first else "    ") + f"{k}: {vv}")
                    first = False
                fm.append(("  - " if first else "    ") + "entries:")
                for e in t["entries"]:
                    if isinstance(e, str):
                        fm.append(f"      - {yaml_str(e)}")
                    else:
                        fm.append(f"      - title: {yaml_str(e['title'])}")
                        fm.append(f"        {'href' if e.get('href') else 'doc'}: {yaml_str(e.get('href') or e.get('doc'))}")
        fm.append("---")
        out = "\n".join(fm) + "\n\n" + body.strip("\n") + "\n"
        p = self.out_path(docname)
        p.parent.mkdir(parents=True, exist_ok=True)
        p.write_text(out, encoding="utf-8")
        self.segments[docname] = self.cur_segments
        self._doctrees_for_i18n[docname] = doctree

    def write_documents(self, docnames):
        # compute top-level ids & titles
        self._doctrees_for_i18n = {}
        self.msg_index = {}
        self.top_ids = {}
        for d in self.env.found_docs:
            dt = self.env.get_doctree(d)
            secs = [n for n in dt.children if isinstance(n, nodes.section)]
            if secs:
                self.top_ids[d] = set(secs[0]["ids"])
        for d in sorted(docnames):
            self.write_doc(d, None)

    def finish(self):
        self.copy_assets()
        self.migrate_translations()
        rep = Path(self.outdir) / "migration-report.txt"
        lines = [f"{v:6d} {k}" for k, v in self.report.most_common()]
        rep.write_text("\n".join(lines + ["", "PROBLEMS:"] + self.problems) + "\n")
        (Path(self.outdir) / "segments.json").write_text(
            json.dumps({d: [s for s, _ in v] for d, v in self.segments.items()}, ensure_ascii=False, indent=0)
        )
        logger.info(f"report in {rep}")

    def copy_assets(self):
        src = Path(self.srcdir)
        dst = Path(self.outdir) / "src/content/docs"
        for p in src.rglob("*"):
            if p.is_dir():
                continue
            rel = p.relative_to(src)
            if rel.parts[0] in ("_extensions", "_static", "_templates", "_build", "locale", "__pycache__"):
                continue
            if p.suffix in (".rst", ".py", ".pyc") or rel.name in ("redirects.txt", "requirements.txt"):
                continue
            t = dst / rel
            t.parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(p, t)

    # -- segments (translation units) --------------------------------------
    def seg(self, node, text: str, renderer: Callable | None = None):
        """Record a translatable segment produced from `node`."""
        if not text.strip():
            return text
        self.cur_segments.append((text, (node, renderer)))
        return text

    # -- block rendering -----------------------------------------------------
    def render_children_blocks(self, node, level) -> str:
        parts = []
        for child in node.children:
            r = self.block(child, level)
            if r is not None and r.strip() != "":
                parts.append(r.strip("\n"))
        return "\n\n".join(parts)

    def extra_anchors(self, node) -> str:
        ids = [i for i in node.get("ids", []) if i in self.needed_ids[self.docname]]
        return "\n".join(f'<span id="{i}" />' for i in ids)

    def block(self, node, level) -> str | None:
        r = self._block(node, level)
        if isinstance(node, (nodes.section, nodes.target)) or r is None:
            return r
        anchors = self.extra_anchors(node)
        return (anchors + "\n\n" + r) if anchors else r

    def _block(self, node, level) -> str | None:
        t = type(node)
        self.report[f"block:{t.__name__}"] += 1
        name = t.__name__
        if isinstance(node, (nodes.substitution_definition, nodes.target, addnodes.index)):
            if isinstance(node, nodes.target) and node.get("refid") is None and node.get("ids"):
                return self.extra_anchors(node)
            return None
        if isinstance(node, nodes.comment):
            if node.source and not node.source.endswith(".rst"):
                return None
            txt = node.astext().strip()
            if not txt:
                return None
            return "{/* " + txt.replace("*/", "* /") + " */}"
        if isinstance(node, nodes.section):
            return self.section(node, level + 1)
        if isinstance(node, nodes.paragraph):
            txt = escape_line_start(self.inline_children(node))
            self.seg(node, txt, lambda n: escape_line_start(self.inline_children(n)))
            return txt
        if isinstance(node, nodes.bullet_list):
            return self.list(node, level, ordered=False)
        if isinstance(node, nodes.enumerated_list):
            return self.list(node, level, ordered=True)
        if isinstance(node, nodes.literal_block):
            return self.code_block(node)
        if isinstance(node, nodes.container) and "literal-block-wrapper" in node.get("classes", []):
            cap = node.next_node(nodes.caption)
            lb = node.next_node(nodes.literal_block)
            return self.code_block(lb, title=cap.astext() if cap else None)
        if isinstance(node, (jsx,)):
            return self.jsx(node, level)
        if isinstance(node, jsx_text):
            inner = self.inline_children(node[0] if len(node) == 1 and isinstance(node[0], nodes.paragraph) else node)
            src_node = node[0] if len(node) == 1 else node
            self.seg(src_node, inner, lambda n: self.inline_children(n))
            return f"{jsx_open(node['name'], node['props'])}{inner}</{node['name']}>"
        if t in ADMONITION_TYPES or isinstance(node, nodes.admonition) or name == "todo_node":
            return self.admonition(node, level)
        if isinstance(node, nodes.image):
            return self.image(node)
        if isinstance(node, nodes.reference) and node.next_node(nodes.image) is not None:
            return self.image(node.next_node(nodes.image))
        if name == "glossary":
            return self.render_children_blocks(node, level)
        if isinstance(node, nodes.figure):
            return self.figure(node, level)
        if isinstance(node, nodes.table):
            return self.table(node, level)
        if isinstance(node, nodes.block_quote):
            inner = self.render_children_blocks(node, level)
            return indent(inner, "> ")
        if isinstance(node, nodes.compound) and "toctree-wrapper" in node.get("classes", []):
            return self.render_children_blocks(node, level)
        if isinstance(node, addnodes.toctree):
            return self.toctree(node)
        if isinstance(node, nodes.definition_list):
            return self.deflist(node, level)
        if isinstance(node, addnodes.only):
            expr = node["expr"].strip()
            inner = self.render_children_blocks(node, level)
            if expr in ("html", "not latex"):
                return f'<Only format="html">\n\n{inner}\n\n</Only>'
            if expr in ("not html", "latex"):
                return f'<Only format="print">\n\n{inner}\n\n</Only>'
            if expr in ("not prbuild",):
                return inner
            raise Unhandled(f"only expr {expr}")
        if isinstance(node, nodes.raw):
            return self.raw(node)
        if isinstance(node, nodes.math_block):
            return "$$\n" + node.astext().strip() + "\n$$"
        if isinstance(node, nodes.transition):
            return "---"
        if isinstance(node, nodes.line_block):
            lines = [self.inline_children(l) for l in node.findall(nodes.line)]
            return "\\\n".join(escape_line_start(l) for l in lines)
        if isinstance(node, nodes.rubric):
            txt = self.inline_children(node)
            self.seg(node, txt, lambda n: self.inline_children(n))
            return f"**{txt}**"
        if name == "meta":
            self.head_meta.append((node.get("name"), node.get("content")))
            return None
        if name == "todolist":
            return "<TodoList />"
        if name in ("contributors_node",):
            raise Unhandled(name)
        if isinstance(node, nodes.container):
            # generic container (sphinx-design leftovers etc.)
            return self.render_children_blocks(node, level)
        if isinstance(node, nodes.compound):
            return self.render_children_blocks(node, level)
        if isinstance(node, nodes.topic):
            return self.render_children_blocks(node, level)
        if isinstance(node, nodes.footnote):
            label = node[0].astext()
            inner = self.render_children_blocks(nodes.Element("", *node.children[1:]), level)
            return f"[^{label}]: " + indent(inner, "    ", first="")
        if isinstance(node, nodes.field_list):
            return self.fieldlist(node, level)
        if isinstance(node, nodes.system_message):
            self.problems.append(f"{self.docname}: system_message {node.astext()[:200]}")
            return None
        if isinstance(node, nodes.title):
            # stray title (e.g. topic)
            txt = self.inline_children(node)
            self.seg(node, txt, lambda n: self.inline_children(n))
            return f"**{txt}**"
        raise Unhandled(f"block node {name} at line {node.line}")

    def section(self, node, level):
        title = node[0]
        assert isinstance(title, nodes.title)
        out = []
        if level == 1 and self.title is None:
            self.title = title.astext()
            self.seg(title, self.title, lambda n: n.astext())
            for i in node["ids"]:
                self.used_heading_ids.add(i)
        else:
            txt = self.inline_children(title)
            self.seg(title, txt, lambda n: self.inline_children(n))
            hlevel = min(level, 6)
            auto = make_id(title.astext())
            ids = list(node["ids"])
            primary_ok = auto in ids and auto not in self.used_heading_ids
            self.used_heading_ids.add(auto)
            extra = [i for i in ids if not (primary_ok and i == auto)]
            # keep explicit anchors that may be linked externally or internally
            for i in extra:
                out.append(f'<span id="{i}" />')
            out.append("#" * hlevel + " " + txt)
        body = self.render_children_blocks(nodes.Element("", *node.children[1:]), level)
        if body:
            out.append(body)
        return "\n\n".join(out)

    def list(self, node, level, ordered):
        items = []
        start = node.get("start", 1)
        for i, li in enumerate(node.children):
            if not isinstance(li, nodes.list_item):
                raise Unhandled("non list_item in list")
            marker = f"{start + i}." if ordered else "-"
            pad = " " * (len(marker) + 1)
            inner = self.render_children_blocks(li, level)
            if not inner.strip():
                inner = ""
            items.append(indent(inner, pad, first=marker + " ") if inner else marker)
        tight = all(
            len([c for c in li.children if not isinstance(c, (nodes.target,))]) <= 1
            for li in node.children
        )
        return ("\n" if tight else "\n\n").join(items)

    def code_block(self, node, title=None):
        lang = (node.get("language") or "").lower()
        lang = {"default": "text", "none": "text", "c++": "cpp", "rest": "rst", "guess": "text"}.get(lang, lang)
        code = node.astext()
        fence = "```"
        while fence in code:
            fence += "`"
        meta = []
        if title:
            meta.append(f"title={json.dumps(title, ensure_ascii=False)}")
        ha = node.get("highlight_args", {}) or {}
        hl = ha.get("hl_lines")
        if hl:
            meta.append("{" + compress_lines(hl) + "}")
        if node.get("linenos"):
            meta.append("showLineNumbers")
        if ha.get("linenostart") not in (None, 1):
            meta.append(f"startLineNumber={ha['linenostart']}")
        return f"{fence}{lang or 'text'}{(' ' + ' '.join(meta)) if meta else ''}\n{code}\n{fence}"

    def admonition(self, node, level):
        name = type(node).__name__
        kind = ADMONITION_TYPES.get(type(node))
        title = None
        children = list(node.children)
        if name == "todo_node":
            kind = "todo"
            children = [c for c in children if not isinstance(c, nodes.title)]
        elif kind is None:
            kind = "note"
            if children and isinstance(children[0], nodes.title):
                t = children.pop(0)
                title = self.inline_children(t)
                self.seg(t, title, lambda n: self.inline_children(n))
        inner = self.render_children_blocks(nodes.Element("", *children), level)
        depth = 3 + inner.count("\n:::") and 3 + max(
            [len(m) for m in re.findall(r"^(:{3,})", inner, re.M)] + [0]
        ) - 2
        colons = ":" * max(3, depth)
        if re.search(r"^:{3,}", inner, re.M):
            colons = ":" * (max(len(m) for m in re.findall(r"^(:{3,})", inner, re.M)) + 1)
        head = f"{colons}{kind}" + (f"[{title}]" if title else "")
        return f"{head}\n{inner}\n{colons}"

    def image_src(self, uri: str) -> str:
        if re.match(r"^\w+://", uri):
            return uri
        docdir = os.path.dirname(self.docname)
        rel = os.path.relpath(uri, docdir or ".")
        rel = Path(rel).as_posix()
        if not rel.startswith("."):
            rel = "./" + rel
        return rel.replace(" ", "%20")

    def image(self, node, inline=False):
        src = self.image_src(node["uri"])
        alt = node.get("alt", "")
        props = {}
        for k in ("width", "height", "scale", "align"):
            if node.get(k) not in (None, ""):
                props[k] = node[k]
        target = None
        if isinstance(node.parent, nodes.reference):
            target = node.parent.get("refuri")
        anchors = "" if not inline else ""
        if alt:
            self.seg(node, alt, None)
        if not props and not target:
            r = f"![{escape_alt(alt)}]({url_dest(src)})"
        else:
            p = {"src": src, "alt": alt}
            p.update(props)
            if target:
                p["href"] = target
            r = jsx_open("Img", p, selfclose=True)
        return (anchors + "\n\n" if anchors else "") + r

    def figure(self, node, level):
        img = node.next_node(nodes.image)
        props = {"src": self.image_src(img["uri"]), "alt": img.get("alt", "")}
        if img.get("alt"):
            self.seg(img, img["alt"], None)
        for k in ("width", "height", "scale"):
            if img.get(k) not in (None, ""):
                props[k] = img[k]
        if node.get("align"):
            props["align"] = node["align"]
        if node.get("width"):
            props["figwidth"] = node["width"]
        if isinstance(img.parent, nodes.reference):
            props["href"] = img.parent.get("refuri")
        cap_parts = []
        for c in node.children:
            if isinstance(c, nodes.caption):
                txt = self.inline_children(c)
                self.seg(c, txt, lambda n: self.inline_children(n))
                cap_parts.append(txt)
            elif isinstance(c, nodes.legend):
                cap_parts.append(self.render_children_blocks(c, level))
        pre = ""
        if not cap_parts:
            return pre + jsx_open("Figure", props, selfclose=True)
        return pre + jsx_open("Figure", props) + "\n\n" + "\n\n".join(cap_parts) + "\n\n</Figure>"

    def simple_table(self, tgroup) -> bool:
        for row in tgroup.findall(nodes.row):
            for entry in row.children:
                if entry.get("morerows") or entry.get("morecols"):
                    return False
                kids = [c for c in entry.children]
                if len(kids) > 1:
                    return False
                if kids and not isinstance(kids[0], nodes.paragraph):
                    return False
        return tgroup.next_node(nodes.thead) is not None

    def table(self, node, level):
        tgroup = node.next_node(nodes.tgroup)
        title = node.next_node(nodes.title)
        pre = ""
        if title is not None and title.parent is node:
            t = self.inline_children(title)
            self.seg(title, t, lambda n: self.inline_children(n))
            pre = f"**{t}**\n\n"
        if self.simple_table(tgroup):
            rows = []
            thead = tgroup.next_node(nodes.thead)
            tbody = tgroup.next_node(nodes.tbody)
            hrows = list(thead.findall(nodes.row))
            if len(hrows) != 1:
                return pre + self.html_table(tgroup, level)
            ncols = len([c for c in tgroup.children if isinstance(c, nodes.colspec)])

            def cells(row):
                out = []
                for e in row.children:
                    if e.children:
                        p = e.children[0]
                        txt = self.inline_children(p, table=True)
                        self.seg(p, txt, lambda n: self.inline_children(n, table=True))
                    else:
                        txt = ""
                    out.append(txt)
                while len(out) < ncols:
                    out.append("")
                return "| " + " | ".join(out) + " |"

            rows.append(cells(hrows[0]))
            rows.append("|" + "|".join(["---"] * ncols) + "|")
            for r in tbody.findall(nodes.row):
                rows.append(cells(r))
            return pre + "\n".join(rows)
        return pre + self.html_table(tgroup, level)

    def html_table(self, tgroup, level):
        out = ["<table>"]
        for part in tgroup.children:
            if isinstance(part, (nodes.thead, nodes.tbody)):
                tag = "thead" if isinstance(part, nodes.thead) else "tbody"
                cell = "th" if tag == "thead" else "td"
                out.append(f"<{tag}>")
                for row in part.children:
                    out.append("<tr>")
                    for e in row.children:
                        attrs = {}
                        if e.get("morecols"):
                            attrs["colSpan"] = e["morecols"] + 1
                        if e.get("morerows"):
                            attrs["rowSpan"] = e["morerows"] + 1
                        inner = self.render_children_blocks(e, level)
                        out.append(jsx_open(cell, attrs) + ("\n\n" + inner + "\n\n" if inner else "") + f"</{cell}>")
                    out.append("</tr>")
                out.append(f"</{tag}>")
        out.append("</table>")
        return "\n".join(out)

    def deflist(self, node, level):
        glossary = "glossary" in node.get("classes", []) or isinstance(node.parent, addnodes.glossary)
        out = ['<dl class="glossary">' if glossary else "<dl>"]
        for item in node.children:
            for c in item.children:
                if isinstance(c, nodes.term):
                    txt = self.inline_children(c)
                    self.seg(c, txt, lambda n: self.inline_children(n))
                    props = {}
                    if c.get("ids"):
                        props["id"] = c["ids"][0]
                    out.append(jsx_open("dt", props) + txt + "</dt>")
                elif isinstance(c, nodes.classifier):
                    out.append("<dd>" + self.inline_children(c) + "</dd>")
                elif isinstance(c, nodes.definition):
                    inner = self.render_children_blocks(c, level)
                    out.append("<dd>\n\n" + inner + "\n\n</dd>")
                else:
                    raise Unhandled(f"deflist child {type(c).__name__}")
        out.append("</dl>")
        return "\n\n".join(out)

    def fieldlist(self, node, level):
        out = ["<dl>"]
        for f in node.children:
            name, body = f.children
            out.append("<dt>" + self.inline_children(name) + "</dt>")
            out.append("<dd>\n\n" + self.render_children_blocks(body, level) + "\n\n</dd>")
        out.append("</dl>")
        return "\n\n".join(out)

    SIM_RE = re.compile(r'new\s+(\w+)\(\s*"(\w+)"\s*(?:,\s*"(\w+)"\s*)?\)')

    def raw(self, node):
        if node.get("format") != "html":
            raise Unhandled(f"raw format {node.get('format')}")
        txt = node.astext()
        m = self.SIM_RE.search(txt)
        if m:
            props = {"sim": m.group(1), "id": m.group(2)}
            if m.group(3):
                props["strategy"] = m.group(3)
            return jsx_open("ControlsSim", props, selfclose=True)
        if "videoPlayer.paused" in txt:
            # click-to-toggle behaviour is built into the <Video> component now
            return None
        raise Unhandled("raw html: " + txt[:100])

    def toctree(self, node):
        entries = []
        for title, ref in node["entries"]:
            if ref == "self":
                continue
            if re.match(r"^\w+://", ref):
                entries.append({"title": title, "href": ref})
                self.seg(node, title, None)
            else:
                rel = os.path.relpath(ref, os.path.dirname(self.docname) or ".")
                rel = Path(rel).as_posix()
                if title:
                    entries.append({"title": title, "doc": rel})
                    self.seg(node, title, None)
                else:
                    entries.append(rel)
        t = {
            "caption": node.get("caption"),
            "maxdepth": node.get("maxdepth") if node.get("maxdepth", -1) > 0 else None,
            "hidden": bool(node.get("hidden")),
            "titlesonly": bool(node.get("titlesonly")),
            "mimic": bool(node.get("mimic")),
            "entries": entries,
        }
        if t["caption"]:
            self.seg(node, t["caption"], None)
        self.toc_list.append(t)
        idx = len(self.toc_list) - 1
        if t["hidden"]:
            return None
        return f"<TocTree index={{{idx}}} />"

    def jsx(self, node, level):
        name = node["name"]
        props = dict(node["props"])
        if node.get("ref_target"):
            props["href"] = self.resolve_doc_or_ref(node["ref_target"], node["ref_doc"])[0]
        if name == "CodeTabs":
            return self.code_tabs(node, level, props)
        if name in ("TabItem",) and "sync" not in props:
            pass
        if not node.children:
            return jsx_open(name, props, selfclose=True)
        inner = self.render_children_blocks(node, level)
        if name == "ButtonLink":
            # button text is inline content
            p = node.next_node(nodes.paragraph)
            txt = self.inline_children(p) if p else inner
            if p is not None:
                self.seg(p, txt, lambda n: self.inline_children(n))
            return jsx_open(name, props) + txt + f"</{name}>"
        return jsx_open(name, props) + "\n\n" + inner + "\n\n" + f"</{name}>"

    def code_tabs(self, node, level, props):
        out = [jsx_open("CodeTabs", props)]
        for c in node.children:
            out.append(self.block(c, level))
        out.append("</CodeTabs>")
        return "\n\n".join(x for x in out if x)

    # -- inline rendering ------------------------------------------------------
    def inline_children(self, node, table=False) -> str:
        s = "".join(self.inline(c, table) for c in node.children)
        s = re.sub(r"[ \t]*\n[ \t]*", " ", s)
        return s.strip()

    def wrap(self, mark, inner, close=None):
        close = close or mark
        a, mid, b = strip_outer_spaces(inner)
        if not mid:
            return inner
        return f"{a}{mark}{mid}{close}{b}"

    def inline(self, node, table=False) -> str:
        t = type(node)
        name = t.__name__
        self.report[f"inline:{name}"] += 1
        if isinstance(node, nodes.Text):
            return escape_text(node.astext().replace("\n", " "), table)
        if isinstance(node, nodes.emphasis):
            if "guilabel" in node.get("classes", []):
                return f"<Gui>{self.inline_children(node, table)}</Gui>"
            return self.wrap("*", self.inline_children(node, table))
        if isinstance(node, nodes.strong):
            return self.wrap("**", self.inline_children(node, table))
        if isinstance(node, nodes.literal):
            if "kbd" in node.get("classes", []):
                return f"<kbd>{escape_text(node.astext())}</kbd>"
            if "guilabel" in node.get("classes", []):
                return f"<Gui>{self.inline_children(node, table)}</Gui>"
            return code_span(node.astext()).replace("|", "\\|") if table else code_span(node.astext())
        if isinstance(node, nodes.title_reference):
            return self.wrap("*", self.inline_children(node, table))
        if isinstance(node, nodes.reference):
            if node.next_node(nodes.image) is not None and len(node.children) == 1:
                return self.image(node[0], inline=True)
            inner = self.inline_children(node, table) or escape_text(node.get("refuri", ""))
            if node.get("refuri"):
                return f"[{inner}]({url_dest(node['refuri'])})"
            if node.get("refid"):
                return f"[{inner}](#{node['refid']})"
            return inner
        if isinstance(node, addnodes.pending_xref):
            return self.xref(node, table)
        if isinstance(node, addnodes.download_reference):
            inner = self.inline_children(node, table)
            target = self.image_src(os.path.normpath(os.path.join(os.path.dirname(self.docname), node["reftarget"])))
            return f"[{inner}]({url_dest(target)})"
        if isinstance(node, nodes.math):
            return "$" + node.astext().strip() + "$"
        if isinstance(node, nodes.superscript):
            return f"<sup>{self.inline_children(node, table)}</sup>"
        if isinstance(node, nodes.subscript):
            return f"<sub>{self.inline_children(node, table)}</sub>"
        if isinstance(node, nodes.abbreviation):
            return f'<abbr title="{node.get("explanation", "")}">{self.inline_children(node, table)}</abbr>'
        if isinstance(node, (nodes.target, addnodes.index)):
            if isinstance(node, nodes.target) and node.get("ids") and node["ids"][0] in self.needed_ids[self.docname]:
                return f'<span id="{node["ids"][0]}" />'
            return ""
        if isinstance(node, nodes.image):
            return self.image(node, inline=True)
        if isinstance(node, nodes.footnote_reference):
            return f"[^{node.astext()}]"
        if isinstance(node, nodes.inline):
            classes = node.get("classes", [])
            if "guilabel" in classes:
                return f"<Gui>{self.inline_children(node, table)}</Gui>"
            return "".join(self.inline(c, table) for c in node.children)
        if isinstance(node, nodes.problematic):
            self.problems.append(f"{self.docname}: problematic inline {node.astext()}")
            return escape_text(node.astext())
        if isinstance(node, nodes.raw):
            raise Unhandled("inline raw")
        if isinstance(node, (addnodes.literal_strong, addnodes.literal_emphasis)):
            return code_span(node.astext())
        if isinstance(node, nodes.generated):
            return self.inline_children(node, table)
        if isinstance(node, nodes.substitution_reference):
            sd = getattr(self, "subdefs", {}).get(node.get("refname"))
            return escape_text(sd.astext() if sd is not None else node.astext())
        raise Unhandled(f"inline node {name} at {node.line} in {self.docname}")

    def resolve_doc_or_ref(self, target: str, refdoc: str) -> tuple[str, str]:
        from sphinx.util import docname_join

        t = target.strip()
        anchor = None
        if "#" in t:
            t, anchor = t.split("#", 1)
        doc = docname_join(refdoc, t.lstrip("/")) if not t.startswith("/") else t.lstrip("/")
        if doc in self.env.found_docs:
            return self.rel_doc_link(self.docname, doc, anchor), self.env.titles[doc].astext()
        lab = t.lower()
        if lab in self.labels:
            d, lid, sect = self.labels[lab]
            return self.rel_doc_link(self.docname, d, self.anchor_for(d, lid)), sect
        if lab in self.anonlabels:
            d, lid = self.anonlabels[lab]
            return self.rel_doc_link(self.docname, d, self.anchor_for(d, lid)), ""
        self.problems.append(f"{self.docname}: unresolved ref {target}")
        return "#", target

    def xref(self, node, table=False) -> str:
        domain = node.get("refdomain")
        reftype = node.get("reftype")
        target = node.get("reftarget", "")
        explicit = node.get("refexplicit")
        inner = self.inline_children(node, table)
        if reftype == "ref" and domain == "std":
            lab = target.lower()
            if lab in self.labels:
                d, lid, sect = self.labels[lab]
                text = inner if explicit else escape_text(sect)
                return f"[{text}]({url_dest(self.rel_doc_link(self.docname, d, self.anchor_for(d, lid)))})"
            if ":" in lab and lab.split(":", 1)[0] in self.config.intersphinx_mapping:
                return f"[{inner}](std:label:{lab.split(':', 1)[1]})"
            if lab in self.anonlabels and explicit:
                d, lid = self.anonlabels[lab]
                return f"[{inner}]({url_dest(self.rel_doc_link(self.docname, d, self.anchor_for(d, lid)))})"
            self.problems.append(f"{self.docname}: unresolved ref {target}")
            return inner
        if reftype == "doc":
            from sphinx.util import docname_join

            doc = docname_join(node["refdoc"], target)
            if target.startswith("/"):
                doc = target.lstrip("/")
            if doc not in self.env.found_docs:
                self.problems.append(f"{self.docname}: unresolved doc {target}")
                return inner
            text = inner if explicit else escape_text(self.env.titles[doc].astext())
            return f"[{text}]({url_dest(self.rel_doc_link(self.docname, doc))})"
        if reftype == "term":
            key = target.lower()
            if key not in self.terms:
                self.problems.append(f"{self.docname}: unresolved term {target}")
                return inner
            d, tid = self.terms[key]
            return f"[{inner}]({url_dest('term:' + tid.removeprefix('term-'))})"
        if domain == "py" or (reftype or "").startswith("py:"):
            rt = reftype.split(":")[-1]
            for inv in self.config.intersphinx_mapping:
                target = target.removeprefix(inv + ":")
            return f"[{inner}](py:{rt}:{target})"
        if reftype == "any":
            href, title = self.resolve_doc_or_ref(target, node["refdoc"])
            return f"[{inner or escape_text(title)}]({url_dest(href)})"
        raise Unhandled(f"xref {domain}:{reftype}:{target}")

    # -- translation migration -------------------------------------------------
    def migrate_translations(self):
        tr_dir = os.environ.get("MIGRATE_TRANSLATIONS")
        if not tr_dir:
            return
        from babel.messages.catalog import Catalog
        from babel.messages.pofile import read_po, write_po
        from sphinx.transforms.i18n import publish_msgstr

        tr_dir = Path(tr_dir)
        out_root = Path(self.outdir) / "locale"
        stats = Counter()
        for langdir in sorted((tr_dir / "locale").iterdir()):
            lang = langdir.name
            if lang == "pot" or not langdir.is_dir():
                continue
            for docname, segs in sorted(self.segments.items()):
                po_path = langdir / "LC_MESSAGES" / (docname + ".po")
                if not po_path.exists():
                    continue
                with po_path.open("rb") as f:
                    old = read_po(f, locale=None, abort_invalid=False)
                trans = {m.id: m.string for m in old if m.id and m.string and not m.fuzzy}
                new = Catalog(
                    locale=None,
                    header_comment=old.header_comment,
                    project=old.project,
                    version=old.version,
                    language_team=old.language_team,
                    last_translator=old.last_translator,
                )
                self.env.temp_data["docname"] = docname
                self.docname = docname
                doctree = self._doctrees_for_i18n[docname]
                self.subdefs = doctree.substitution_defs
                settings = doctree.settings
                settings.env = self.env
                seen = set()
                for newid, (node, renderer) in segs:
                    if newid in seen:
                        continue
                    oldids = self.msg_index.get(id(node), [])
                    for oldid in oldids:
                        if oldid not in trans:
                            continue
                        msgstr = trans[oldid]
                        try:
                            if renderer is None:
                                newstr = msgstr
                            else:
                                tnode = self._parse_translation(node, msgstr, settings)
                                newstr = renderer(tnode)
                        except Exception as e:  # noqa
                            stats["error"] += 1
                            self.problems.append(f"i18n {lang} {docname}: {e!r} for {oldid[:60]}")
                            continue
                        if newstr:
                            new.add(newid, newstr, auto_comments=[], locations=[])
                            seen.add(newid)
                            stats["migrated"] += 1
                        break
                    else:
                        stats["untranslated"] += 1
                if len(new):
                    out = out_root / lang / "LC_MESSAGES" / (docname + ".po")
                    out.parent.mkdir(parents=True, exist_ok=True)
                    with out.open("wb") as f:
                        write_po(f, new, width=76, omit_header=False)
                    # write_po cannot keep the original header comment verbatim
                    text = out.read_text(encoding="utf-8")
                    text = re.sub(r"\A(#.*\n)*", "", text)
                    out.write_text(old.header_comment + "\n" + text, encoding="utf-8")
            # sphinx.po etc are not page catalogs; keep them
        self.problems.append(f"i18n stats: {dict(stats)}")

    def _parse_translation(self, node, msgstr, settings):
        # Sphinx's roles/directives (:ref:, :term:, ...) are only visible inside this context
        from sphinx.util.docutils import sphinx_domains

        with sphinx_domains(self.env):
            return self._parse_translation_inner(node, msgstr, settings)

    def _parse_translation_inner(self, node, msgstr, settings):
        from sphinx.transforms.i18n import publish_msgstr

        source = node.source or ""
        if isinstance(node, nodes.title):
            msgstr_src = msgstr + "\n" + "=" * len(msgstr) * 2
            doc = publish_msgstr(self.app, msgstr_src, source, node.line or 0, self.config, settings)
            if isinstance(doc, nodes.section):
                return doc[0]
            t = doc.next_node(nodes.title)
            return t if t is not None else doc
        if isinstance(node, nodes.term):
            msgstr_src = msgstr + "\n\n   dummy"
        else:
            msgstr_src = msgstr
        p = publish_msgstr(self.app, msgstr_src, source, node.line or 0, self.config, settings)
        if isinstance(p, nodes.definition_list):
            return p.next_node(nodes.term)
        if isinstance(p, nodes.paragraph):
            return p
        para = p.next_node(nodes.paragraph) if not isinstance(p, nodes.paragraph) else p
        if para is None:
            raise ValueError(f"cannot parse translation into paragraph: {type(p).__name__}")
        return para


def escape_alt(s: str) -> str:
    return s.replace("\\", "\\\\").replace("[", "\\[").replace("]", "\\]")


def compress_lines(lines) -> str:
    lines = sorted(set(lines))
    out = []
    start = prev = None
    for n in lines:
        if start is None:
            start = prev = n
        elif n == prev + 1:
            prev = n
        else:
            out.append(f"{start}" if start == prev else f"{start}-{prev}")
            start = prev = n
    if start is not None:
        out.append(f"{start}" if start == prev else f"{start}-{prev}")
    return ",".join(out)


def setup(app: Sphinx):
    app.add_builder(MdxBuilder)
    app.add_config_value("rst2mdx_drafts", [], "env")
    for name in ("rli", "remoteliteralinclude"):
        app.add_directive(name, RemoteLiteralInclude, override=True)
    app.add_directive("youtube", YouTube, override=True)
    app.add_directive("video", Video, override=True)
    app.add_directive("wpilibrelease", WpilibRelease, override=True)
    app.add_directive("contributors", Contributors, override=True)
    app.add_directive("toptranslators", TopTranslators, override=True)
    app.add_directive("tab-set", TabSet, override=True)
    app.add_directive("tab-item", TabItem, override=True)
    app.add_directive("tab-set-code", TabSetCode, override=True)
    app.add_directive("grid", Grid, override=True)
    app.add_directive("grid-item-card", GridItemCard, override=True)
    app.add_directive("button-ref", ButtonRef, override=True)
    app.add_directive("button-link", ButtonLink, override=True)
    app.add_directive("collapse", Collapse, override=True)
    app.add_directive("mimictoc", MimicToc, override=True)
    app.add_node(jsx)
    app.add_node(jsx_text)
    return {"parallel_read_safe": False, "parallel_write_safe": False}
