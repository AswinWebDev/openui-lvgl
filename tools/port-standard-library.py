#!/usr/bin/env python3
"""Port the standard OpenUI component library's signatures to the gateway.

Reads the compiled genui-lib of @openuidev/react-ui (MIT, Thesys Inc.) as text,
never running it, and writes host/standard/schemas.mjs: every zod schema and
defineComponent() call of `openuiLibrary`, in dependency order, with each React
renderer replaced by the native LVGL descriptor `native("<Name>")` supplies.
Component names, prop order, types, enums, optional props and bindings stay
exactly as upstream, so the parser and validator see the same library.

    python3 -I tools/port-standard-library.py <node_modules>/@openuidev/react-ui
"""
import json
import re
import sys
from pathlib import Path

PKG = Path(sys.argv[1]).resolve()
LIB = PKG / "dist" / "genui-lib"
OUT = Path(__file__).resolve().parent.parent / "host" / "standard" / "schemas.mjs"
VERSION = json.loads((PKG / "package.json").read_text())["version"]


def match_close(src, i):
    """Index just past the bracket that closes src[i] ('(', '[' or '{'), skipping strings, comments and regexes."""
    pairs = {"(": ")", "[": "]", "{": "}"}
    stack = [pairs[src[i]]]
    j = i + 1
    while j < len(src):
        c = src[j]
        if c in "\"'`":
            q = c
            j += 1
            while src[j] != q:
                if src[j] == "\\":
                    j += 1
                j += 1
        elif src.startswith("//", j):
            j = src.index("\n", j)
        elif src.startswith("/*", j):
            j = src.index("*/", j) + 1
        elif c in pairs:
            stack.append(pairs[c])
        elif c in ")]}":
            if c != stack.pop():
                raise ValueError(f"unbalanced at {j}")
            if not stack:
                return j + 1
        j += 1
    raise ValueError("unterminated")


def statement_end(src, i):
    """End of the top-level statement starting at i (after its ';' or line end at depth 0)."""
    j = i
    while j < len(src):
        c = src[j]
        if c in "([{":
            j = match_close(src, j)
            continue
        if c in "\"'`":
            q = c
            j += 1
            while src[j] != q:
                if src[j] == "\\":
                    j += 1
                j += 1
        elif c == ";":
            return j + 1
        j += 1
    return j


def top_level_consts(src):
    """(name, text) for each top-level `const X = ...;` whose value is a schema or a component."""
    out = []
    for m in re.finditer(r"^(export )?const (\w+) = ", src, re.M):
        end = statement_end(src, m.end())
        value = src[m.end():end].strip().rstrip(";")
        if re.match(r"^(z\s*\.|defineComponent\(|reactive\(|action\(|\w+Schema\b)", value):
            out.append((m.group(2), value))
    return out


def schema_factories(src):
    """(name, text) for each top-level `function createXSchema(...) { ... }` (a schema built from its item component)."""
    out = []
    for m in re.finditer(r"^(export )?function (create\w*Schema)\(", src, re.M):
        body = src.index("{", m.end())
        out.append((m.group(2), "function " + src[m.start(2):match_close(src, body)]))
    return out


def object_keys(obj_src):
    """Top-level 'key: value' spans of an object literal source '{ ... }'."""
    keys = []
    i = 1
    while i < len(obj_src) - 1:
        m = re.compile(r"\s*(\w+)\s*:\s*").match(obj_src, i)
        if not m:
            i += 1
            continue
        start = m.end()
        j = start
        while j < len(obj_src) - 1 and obj_src[j] != ",":
            if obj_src[j] in "([{":
                j = match_close(obj_src, j)
                continue
            if obj_src[j] in "\"'`":
                q = obj_src[j]
                j += 1
                while obj_src[j] != q:
                    if obj_src[j] == "\\":
                        j += 1
                    j += 1
            j += 1
        keys.append((m.group(1), obj_src[start:j].strip()))
        i = j + 1
    return keys


def port_component(value):
    """defineComponent({ name, props, description, component }) with the renderer swapped for native()."""
    open_ = value.index("{")
    obj = value[open_:match_close(value, open_)]
    keys = dict(object_keys(obj))
    name = json.loads(keys["name"])
    return name, (
        "defineComponent({\n"
        f"  name: {keys['name']},\n"
        f"  props: {keys['props']},\n"
        f"  description: {keys['description']},\n"
        f"  component: native({keys['name']}),\n"
        "})"
    )


# The library's component list, in upstream order.
lib_src = (LIB / "openuiLibrary.js").read_text()
call = lib_src[lib_src.index("createLibrary(") + len("createLibrary"):]
call = call[: match_close(call, 0)]
comp_list = re.search(r"components:\s*(\[)", call)
comp_src = call[comp_list.start(1): match_close(call, comp_list.start(1))]
LIBRARY = re.findall(r"\b([A-Z]\w+)\b", re.sub(r"//.*", "", comp_src))

defs = {}  # identifier -> source
component_names = {}  # identifier -> component name
SHARED = [PKG / "dist" / "components" / "_shared" / "icons" / "schema.js"]  # iconPropsSchema
for f in sorted(LIB.rglob("*.js")) + SHARED:
    if "prompt-options" in f.parts or (f.parent == LIB and f.name.startswith(("openui", "index"))):
        continue
    src = f.read_text()
    for ident, value in schema_factories(src) + top_level_consts(src):
        if value.startswith("defineComponent("):
            cname, value = port_component(value)
            component_names[ident] = cname
        if ident in defs and defs[ident] != value:
            raise SystemExit(f"{ident} is defined twice with different values ({f})")
        defs[ident] = value

# Re-exports: `export { X as Y }` and `export const Y = X` aliases in index files.
for f in sorted(LIB.rglob("*.js")):
    for orig, alias in re.findall(r"\b(\w+) as (\w+)\b", f.read_text()):
        if orig in defs and alias not in defs:
            defs[alias] = orig

missing = [n for n in LIBRARY if n not in defs]
if missing:
    raise SystemExit(f"library components not found: {missing}")


STRING = re.compile(r'"(?:[^"\\]|\\.)*"|\'(?:[^\'\\]|\\.)*\'|`(?:[^`\\]|\\.)*`')


def deps(ident):
    code = STRING.sub('""', defs[ident])  # names inside descriptions are not references
    return {d for d in re.findall(r"\b([A-Za-z_]\w*)\b", code) if d in defs and d != ident}


# Keep only what the library needs, in dependency order.
needed, stack = set(), list(LIBRARY)
while stack:
    n = stack.pop()
    if n not in needed:
        needed.add(n)
        stack.extend(deps(n))
order, done = [], set()


def visit(n, path=()):
    if n in done:
        return
    if n in path:
        raise SystemExit(f"cycle: {' -> '.join(path + (n,))}")
    for d in sorted(deps(n)):
        visit(d, path + (n,))
    done.add(n)
    order.append(n)


for n in sorted(needed):
    visit(n)

lines = [
    f"// GENERATED by tools/port-standard-library.py from @openuidev/react-ui {VERSION} (genui-lib).",
    "// Do not edit: re-run the tool. Upstream: Copyright (c) Thesys Inc., MIT License (see LICENSE.upstream).",
    "// The standard OpenUI library's component signatures, with each React renderer replaced",
    "// by the native LVGL descriptor native(name) returns.",
    'import { z } from "zod/v4";',
    'import { action, defineComponent } from "@openuidev/lang-core";',
    'import { reactive } from "@openuidev/lang-core/runtime";',
    "",
    "/** @param {(name: string) => object} native */",
    "export function standardComponents(native) {",
]
for n in order:
    text = defs[n] if defs[n].startswith("function ") else f"const {n} = {defs[n]};"
    lines.append(("  " + text).replace("\n", "\n  "))
lines.append("  return [" + ", ".join(LIBRARY) + "];")
lines.append("}")
lines.append("")
lines.append("/** Component names in upstream library order. */")
lines.append("export const STANDARD_NAMES = " + json.dumps([component_names.get(n) or component_names.get(defs[n], n) for n in LIBRARY]) + ";")
lines.append("")
# Prompt data, verbatim: the component groups with their usage notes, the example
# programs and the additional rules the official prompt gives a model.
def literal(src, name):
    m = re.search(r"export const " + name + r" = ", src)
    start = m.end()
    return src[start:match_close(src, start)]


opts_src = (LIB / "prompt-options" / "index.js").read_text()
lines.append("/** Upstream component groups and their notes for a model, verbatim. */")
lines.append("export const STANDARD_GROUPS = " + literal(lib_src, "openuiComponentGroups") + ";")
lines.append("")
lines.append("/** Upstream example programs for a model, verbatim. */")
lines.append("export const STANDARD_EXAMPLES = " + literal(opts_src, "openuiExamples") + ";")
lines.append("")
lines.append("/** Upstream additional prompt rules, verbatim. */")
lines.append("export const STANDARD_RULES = " + literal(opts_src, "openuiAdditionalRules") + ";")
lines.append("")

OUT.parent.mkdir(parents=True, exist_ok=True)
OUT.write_text("\n".join(lines))
print(f"{OUT}: {len(LIBRARY)} components, {len(order)} definitions")
